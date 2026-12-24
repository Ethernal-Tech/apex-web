// @title Cardano API
// @version 1.0
// @BasePath /api
// @securityDefinitions.apikey ApiKeyAuth
// @in header
// @name X-API-Key
package controllers

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"strings"
	"time"

	commonRequest "github.com/Ethernal-Tech/cardano-api/api/model/common/request"
	commonResponse "github.com/Ethernal-Tech/cardano-api/api/model/common/response"
	"github.com/Ethernal-Tech/cardano-api/api/utils"
	utxotransformer "github.com/Ethernal-Tech/cardano-api/api/utxo_transformer"
	cardanotx "github.com/Ethernal-Tech/cardano-api/cardano"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	solanatx "github.com/Ethernal-Tech/cardano-api/solana"
	infracommon "github.com/Ethernal-Tech/cardano-infrastructure/common"
	"github.com/Ethernal-Tech/cardano-infrastructure/sendtx"
	"github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	solTxSender "github.com/Ethernal-Tech/solana-infrastructure/sendtx"

	solanawallet "github.com/Ethernal-Tech/solana-infrastructure/wallet"
	cache "github.com/dgraph-io/ristretto"
	goEthCommon "github.com/ethereum/go-ethereum/common"
	"github.com/gagliardetto/solana-go"
	"github.com/hashicorp/go-hclog"
)

const (
	getLockedTokensCacheKeyName  = "default"
	getLockedTokensCacheDuration = time.Second * 30
)

type SkylineTxControllerImpl struct {
	appConfig            *core.AppConfig
	usedUtxoCacher       *utxotransformer.UsedUtxoCacher
	getLockedTokensCache *cache.Cache
	logger               hclog.Logger
}

var _ core.APIController = (*SkylineTxControllerImpl)(nil)

func NewSkylineTxController(
	appConfig *core.AppConfig,
	logger hclog.Logger,
) *SkylineTxControllerImpl {
	getLockedTokensCache, err := cache.NewCache(&cache.Config{
		NumCounters: 1,       // recommended: 10x the number of items you expect to store
		MaxCost:     1 << 20, // max cost in bytes (1MB here)
		BufferItems: 64,
	})
	if err != nil {
		logger.Warn("can't initialise a new cache", "err", err)
	}

	return &SkylineTxControllerImpl{
		appConfig:            appConfig,
		usedUtxoCacher:       utxotransformer.NewUsedUtxoCacher(appConfig.UtxoCacheTimeout),
		getLockedTokensCache: getLockedTokensCache,
		logger:               logger,
	}
}

func (*SkylineTxControllerImpl) GetPathPrefix() string {
	return "CardanoTx"
}

func (c *SkylineTxControllerImpl) GetEndpoints() []*core.APIEndpoint {
	return []*core.APIEndpoint{
		{Path: "GetBridgingTxFee", Method: http.MethodPost, Handler: c.getBridgingTxFee},
		{Path: "CreateBridgingTx", Method: http.MethodPost, Handler: c.createBridgingTx},
		{Path: "CreateSolanaBridgingTx", Method: http.MethodPost, Handler: c.createSolanaBridgingTx},
		{Path: "GetBitcoinBridgingTxFee", Method: http.MethodPost, Handler: c.getBitcoinBridgingTxFee},
		{Path: "CreateBitcoinBridgingTx", Method: http.MethodPost, Handler: c.createBitcoinBridgingTx},
		{Path: "GetSettings", Method: http.MethodGet, Handler: c.getSettings},
		{Path: "GetLockedTokens", Method: http.MethodGet, Handler: c.getLockedAmountOfTokens},
		{Path: "GetBridgingAddresses", Method: http.MethodGet, Handler: c.getBridgingAddresses},
		{Path: getBalancePath, Method: http.MethodGet, Handler: c.getBalance},
		{Path: "GetLatestSlot", Method: http.MethodGet, Handler: c.getLatestSlot},
	}
}

// @Summary Get fees required for a bridging transaction
// @Description Returns the transaction and bridging fees that the sender must pay on the source chain. The bridging fee covers the cost for the fee payer to submit the transaction on the destination chain.
// @Tags CardanoTx
// @Accept json
// @Produce json
// @Param data body commonRequest.CreateBridgingTxRequest true "Bridging transaction data"
// @Success 200 {object} commonResponse.BridgingTxFeeResponse "OK - Returns calculated fees."
// @Failure 400 {object} commonResponse.ErrorResponse "Bad Request – Validation error due to input data not meeting required conditions."
// @Failure 401 {object} commonResponse.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} commonResponse.ErrorResponse "Internal server error"
// @Security ApiKeyAuth
// @Router /CardanoTx/GetBridgingTx [POST]
func (c *SkylineTxControllerImpl) getBridgingTxFee(w http.ResponseWriter, r *http.Request) {
	requestBody, ok := utils.DecodeModel[commonRequest.CreateBridgingTxRequest](w, r, c.logger)
	if !ok {
		return
	}

	c.logger.Debug("getBridgingTxFee request", "body", requestBody, "url", r.URL)

	currencyID, err := c.appConfig.SkylineBridgingSettings.GetCurrencyID(requestBody.SourceChainID)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	err = c.validateAndFillOutCreateBridgingTxRequest(currencyID, &requestBody)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	txFeeInfo, bridgingRequestMetadata, err := c.calculateTxFee(r.Context(), currencyID, requestBody)
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusInternalServerError, err, c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, commonResponse.NewBridgingTxFeeResponse(
		txFeeInfo.Fee, bridgingRequestMetadata.BridgingFee, bridgingRequestMetadata.OperationFee), c.logger)
}

// @Summary Create a bridging transaction
// @Description Builds a bridging transaction with all required fees and metadata. The transaction must be signed and submitted separately.
// @Tags CardanoTx
// @Accept json
// @Produce json
// @Param data body commonRequest.CreateBridgingTxRequest true "Bridging transaction data"
// @Success 200 {object} commonResponse.BridgingTxResponse "OK - Returns the raw transaction data, transaction hash, and calculated bridging fee and amounts."
// @Failure 400 {object} commonResponse.ErrorResponse "Bad Request – Validation error due to input data not meeting required conditions."
// @Failure 401 {object} commonResponse.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} commonResponse.ErrorResponse "Internal server error"
// @Security ApiKeyAuth
// @Router /CardanoTx/CreateBridgingTx [POST]
func (c *SkylineTxControllerImpl) createBridgingTx(w http.ResponseWriter, r *http.Request) {
	requestBody, ok := utils.DecodeModel[commonRequest.CreateBridgingTxRequest](w, r, c.logger)
	if !ok {
		return
	}

	c.logger.Debug("createBridgingTx request", "body", requestBody, "url", r.URL)

	currencyID, err := c.appConfig.SkylineBridgingSettings.GetCurrencyID(requestBody.SourceChainID)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	err = c.validateAndFillOutCreateBridgingTxRequest(currencyID, &requestBody)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	txInfo, bridgingRequestMetadata, err := c.createTx(r.Context(), currencyID, requestBody)
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusInternalServerError, err, c.logger)

		return
	}

	amounts := bridgingRequestMetadata.GetOutputAmounts(currencyID)
	amounts.CurrencyLovelace -= bridgingRequestMetadata.BridgingFee + bridgingRequestMetadata.OperationFee

	utils.WriteResponse(
		w, r, http.StatusOK,
		commonResponse.NewBridgingTxResponse(
			txInfo.TxRaw, txInfo.TxHash,
			bridgingRequestMetadata.BridgingFee, bridgingRequestMetadata.OperationFee,
			amounts.CurrencyLovelace, amounts.NativeTokens), c.logger,
	)
}

func (c *SkylineTxControllerImpl) createSolanaBridgingTx(w http.ResponseWriter, r *http.Request) {
	requestBody, ok := utils.DecodeModel[commonRequest.CreateSolanaBridgingTxRequest](w, r, c.logger)
	if !ok {
		return
	}

	c.logger.Debug("createSolanaBridgingTx request", "body", requestBody, "url", r.URL)

	currencyID, err := c.appConfig.SkylineBridgingSettings.GetCurrencyID(requestBody.SourceChainID)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	bridgingReq := requestBody.ToCreateBridgingTxRequest()

	err = c.validateAndFillOutCreateBridgingTxRequest(currencyID, &bridgingReq)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return
	}

	txInfo, err := c.createSolanaTx(r.Context(), currencyID, bridgingReq)
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusInternalServerError, err, c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, txInfo, c.logger)
}

// @Summary Get bridge settings
// @Description Returns the participating chains with their specific settings, global bridge configuration (such as minimum and maximum allowed bridging amounts), and, for each source chain, the native token that will be received on the destination chain.
// @Tags CardanoTx
// @Produce json
// @Success 200 {object} commonResponse.SkylineSettingsResponse "OK - Returns the configuration settings."
// @Failure 401 {object} commonResponse.ErrorResponse "Unauthorized – API key missing or invalid."
// @Security ApiKeyAuth
// @Router /CardanoTx/GetSettings [get]
func (c *SkylineTxControllerImpl) getSettings(w http.ResponseWriter, r *http.Request) {
	c.logger.Debug("getSettings request", "url", r.URL)

	utils.WriteResponse(
		w, r, http.StatusOK,
		commonResponse.NewSkylineSettingsResponse(c.appConfig), c.logger)
}

func (c *SkylineTxControllerImpl) validateAndFillOutCreateBridgingTxRequest(
	srcCurrencyID uint16,
	requestBody *commonRequest.CreateBridgingTxRequest,
) error {
	cardanoSrcConfig, _, solanaSrcConfig := c.appConfig.GetChainConfig(requestBody.SourceChainID)
	if cardanoSrcConfig == nil && solanaSrcConfig == nil {
		return fmt.Errorf("origin chain not registered: %v", requestBody.SourceChainID)
	}

	if solanaSrcConfig != nil {
		if !common.IsValidSolanaReceiverAddress(requestBody.SenderAddr) {
			return fmt.Errorf("invalid sender address: %s", requestBody.SenderAddr)
		}
	}

	cardanoDestConfig, ethDestConfig, solanaDestConfig := c.appConfig.GetChainConfig(requestBody.DestinationChainID)
	bitcoinDestConfig := c.appConfig.GetBitcoinChainConfig(requestBody.DestinationChainID)

	if cardanoDestConfig == nil && ethDestConfig == nil && solanaDestConfig == nil && bitcoinDestConfig == nil {
		return fmt.Errorf("destination chain not registered: %v", requestBody.DestinationChainID)
	}

	if solanaSrcConfig != nil && solanaDestConfig != nil {
		return fmt.Errorf(
			"bridging from %s to %s is not supported", requestBody.SourceChainID, requestBody.DestinationChainID)
	}

	if len(requestBody.Transactions) == 0 {
		return fmt.Errorf("no receivers in metadata: %v", requestBody)
	}

	if len(requestBody.Transactions) > c.appConfig.SkylineBridgingSettings.MaxReceiversPerBridgingRequest {
		return fmt.Errorf("number of receivers in metadata greater than maximum allowed - no: %v, max: %v, requestBody: %v",
			len(requestBody.Transactions), c.appConfig.SkylineBridgingSettings.MaxReceiversPerBridgingRequest, requestBody)
	}

	if solanaDestConfig != nil && len(requestBody.Transactions) > 1 {
		return fmt.Errorf("number of receivers in metadata greater than maximum allowed "+
			"for solana destination chain. no: %v, max: %v, requestBody: %v",
			len(requestBody.Transactions), 1, requestBody)
	}

	var srcMinAmount uint64

	if cardanoSrcConfig != nil {
		srcMinUtxoChainValue, srcFound := c.appConfig.SkylineBridgingSettings.MinUtxoChainValue[requestBody.SourceChainID]
		if !srcFound {
			return fmt.Errorf("no MinUtxoChainValue for source chain: %s", requestBody.SourceChainID)
		}

		srcMinAmount = srcMinUtxoChainValue
	} else {
		srcMinColCoinsAmount, found :=
			c.appConfig.SkylineBridgingSettings.MinColCoinsAllowedToBridge[requestBody.SourceChainID]
		if !found || srcMinColCoinsAmount.Sign() == 0 {
			return fmt.Errorf("no min value to bridge for source chain: %s", requestBody.SourceChainID)
		}

		srcMinAmount = srcMinColCoinsAmount.Uint64()
	}

	destCurrencyID, err := c.appConfig.SkylineBridgingSettings.GetCurrencyID(requestBody.DestinationChainID)
	if err != nil {
		return err
	}

	operationFeeBigInt, found := c.appConfig.SkylineBridgingSettings.MinOperationFee[requestBody.SourceChainID]
	if !found {
		return fmt.Errorf("no min operation fee for chain: %s", requestBody.SourceChainID)
	}

	operationFee := operationFeeBigInt.Uint64()

	// this is just convenient way to setup default operation fee
	if requestBody.OperationFee == 0 {
		requestBody.OperationFee = operationFee
	}

	if requestBody.OperationFee < operationFee {
		return fmt.Errorf("operation fee in request body is less than minimum: %v", requestBody)
	}

	amountSums := make(map[uint16]*big.Int)
	feeSum := uint64(0)
	bitcoinPayoutSum := uint64(0)
	transactions := make([]commonRequest.CreateBridgingTxTransactionRequest, 0, len(requestBody.Transactions))

	for _, receiver := range requestBody.Transactions {
		if receiver.TokenID == 0 {
			receiver.TokenID = srcCurrencyID
		}

		if ethDestConfig != nil && normalizeAddr(receiver.Addr) == normalizeAddr(common.EthZeroAddr) {
			return common.ErrZeroDestinationAddress
		}

		// if fee address is specified in transactions just add amount to the fee sum
		// otherwise keep this transaction
		if cardanoDestConfig != nil &&
			normalizeAddr(receiver.Addr) == normalizeAddr(cardanoDestConfig.BridgingAddresses.FeeAddress) {
			if receiver.TokenID != srcCurrencyID {
				return fmt.Errorf("fee receiver invalid. receiver: %v", receiver)
			}

			feeSum += receiver.Amount

			continue
		}

		tokenPair, err := c.appConfig.SkylineBridgingSettings.GetTokenPair(
			requestBody.SourceChainID,
			requestBody.DestinationChainID,
			receiver.TokenID,
		)
		if err != nil {
			return fmt.Errorf("requestBody: %v, err: %w", requestBody, err)
		}

		if tokenPair.SourceTokenID == srcCurrencyID {
			if receiver.Amount < srcMinAmount {
				return fmt.Errorf(
					"found an value below minimum value in receivers, receiver: %v. min: %v",
					receiver, srcMinAmount)
			}
		}

		//nolint:gocritic
		if cardanoDestConfig != nil {
			if !cardanotx.IsValidOutputAddress(receiver.Addr, cardanoDestConfig.NetworkID) {
				return fmt.Errorf("found an invalid receiver addr in request body. receiver: %v", receiver)
			}

			if tokenPair.DestinationTokenID == destCurrencyID {
				dstMinUtxoChainValue, dstFound :=
					c.appConfig.SkylineBridgingSettings.MinUtxoChainValue[requestBody.DestinationChainID]
				if !dstFound {
					return fmt.Errorf("no MinUtxoChainValue for dst chain: %s", requestBody.DestinationChainID)
				}

				if receiver.Amount < dstMinUtxoChainValue {
					return fmt.Errorf(
						"found an value below minimum value in receivers, receiver: %v. min: %v",
						receiver, dstMinUtxoChainValue)
				}
			}

			if tokenPair.SourceTokenID != srcCurrencyID && tokenPair.DestinationTokenID != destCurrencyID {
				minColCoinsAllowedToBridge, err := utils.GetMinColoredCoinsAllowedToBridge(
					requestBody.SourceChainID,
					requestBody.DestinationChainID,
					c.appConfig.SkylineBridgingSettings,
				)
				if err != nil {
					return err
				}

				if receiver.Amount < minColCoinsAllowedToBridge.Uint64() {
					return fmt.Errorf(
						"found an value below minimum value in receivers, receiver: %v. min: %v",
						receiver, minColCoinsAllowedToBridge.Uint64())
				}
			}
		} else if ethDestConfig != nil {
			if !goEthCommon.IsHexAddress(receiver.Addr) {
				return fmt.Errorf("found an invalid receiver addr in request body. receiver: %v", receiver)
			}

			minColCoinsAllowedToBridge, err := utils.GetMinColoredCoinsAllowedToBridge(
				requestBody.SourceChainID,
				requestBody.DestinationChainID,
				c.appConfig.SkylineBridgingSettings,
			)
			if err != nil {
				return err
			}

			if receiver.Amount < minColCoinsAllowedToBridge.Uint64() {
				return fmt.Errorf(
					"found an value below minimum value in receivers, receiver: %v. min: %v",
					receiver, minColCoinsAllowedToBridge.Uint64())
			}
		} else if bitcoinDestConfig != nil {
			sats, err := c.validateBitcoinPayout(
				requestBody, bitcoinDestConfig, receiver, tokenPair, srcCurrencyID, destCurrencyID)
			if err != nil {
				return err
			}

			bitcoinPayoutSum += sats
		} else {
			if !common.IsValidSolanaReceiverAddress(receiver.Addr) {
				return fmt.Errorf("found an invalid receiver addr in request body. receiver: %v", receiver)
			}

			minColCoinsAllowedToBridge, err := utils.GetMinColoredCoinsAllowedToBridge(
				requestBody.SourceChainID,
				requestBody.DestinationChainID,
				c.appConfig.SkylineBridgingSettings,
			)
			if err != nil {
				return err
			}

			if receiver.Amount < minColCoinsAllowedToBridge.Uint64() {
				return fmt.Errorf(
					"found an value below minimum value in receivers, receiver: %v. min: %v",
					receiver, minColCoinsAllowedToBridge.Uint64())
			}
		}

		if sum, ok := amountSums[tokenPair.SourceTokenID]; ok {
			sum.Add(sum, new(big.Int).SetUint64(receiver.Amount))
		} else {
			amountSums[tokenPair.SourceTokenID] = new(big.Int).SetUint64(receiver.Amount)
		}

		transactions = append(transactions, receiver)
	}

	requestBody.Transactions = transactions

	if bitcoinDestConfig != nil {
		maxSats := c.appConfig.SkylineBridgingSettings.
			BitcoinMaxAmountAllowedToBridgeSats[requestBody.DestinationChainID]
		if bitcoinPayoutSum > maxSats {
			return fmt.Errorf("sum of receiver amounts greater than maximum allowed: %d sat, max: %d sat",
				bitcoinPayoutSum, maxSats)
		}
	}

	currencyAmount, currencyFound := amountSums[srcCurrencyID]

	maxAllowedBigInt, success := new(big.Int).SetString(c.appConfig.SkylineBridgingSettings.MaxAmountAllowedToBridge, 10)
	if !success {
		return fmt.Errorf("failed to parse MaxAmountAllowedToBridge as big.Int")
	}

	if currencyFound {
		maxCurrAmt := common.WeiToDfm(maxAllowedBigInt)
		if maxCurrAmt != nil && maxCurrAmt.Sign() == 1 && currencyAmount.Cmp(maxCurrAmt) == 1 {
			return fmt.Errorf("sum of receiver currency amounts greater than maximum allowed: %v, for request: %v",
				maxCurrAmt, requestBody)
		}
	}

	// Remove currency entry from the map
	delete(amountSums, srcCurrencyID)

	maxAllowedBigInt, success = new(big.Int).SetString(
		c.appConfig.SkylineBridgingSettings.MaxTokenAmountAllowedToBridge, 10)
	if !success {
		return fmt.Errorf("failed to parse MaxTokenAmountAllowedToBridge as big.Int")
	}

	maxTokAmnt := common.WeiToDfm(maxAllowedBigInt)
	if maxTokAmnt != nil && maxTokAmnt.Sign() > 0 {
		for tokID, tokAmnt := range amountSums {
			if tokAmnt.Cmp(maxTokAmnt) == 1 {
				return fmt.Errorf(
					"sum of receiver token amounts greater than maximum allowed. tokenID: %v, maxAmnt: %v, for request: %v",
					tokID, maxTokAmnt, requestBody)
			}
		}
	}

	requestBody.BridgingFee += feeSum

	minFee, found := c.appConfig.SkylineBridgingSettings.GetMinBridgingFee(requestBody.SourceChainID, len(amountSums) > 0)
	if !found {
		return fmt.Errorf("no minimal fee for chain: %s", requestBody.SourceChainID)
	}

	// this is just convenient way to setup default min fee
	if requestBody.BridgingFee == 0 {
		requestBody.BridgingFee = minFee
	}

	if requestBody.BridgingFee < minFee {
		return fmt.Errorf("bridging fee in request body is less than minimum: %v", requestBody)
	}

	return nil
}

func (c *SkylineTxControllerImpl) createSolanaTx(
	ctx context.Context,
	currencyID uint16,
	requestBody commonRequest.CreateBridgingTxRequest,
) (*commonResponse.CreateSolanaBridgingTxFullResponse, error) {
	_, _, solanaSrcConfig := c.appConfig.GetChainConfig(requestBody.SourceChainID)
	if solanaSrcConfig == nil {
		return nil, fmt.Errorf("source chain not registered: %v", requestBody.SourceChainID)
	}

	if solanaSrcConfig.ChainSpecific == nil {
		return nil, fmt.Errorf("missing chain specific config for source chain: %s", requestBody.SourceChainID)
	}

	txProvider := solanaSrcConfig.ChainSpecific.TxProvider
	if txProvider == nil {
		return nil, fmt.Errorf("tx provider is not defined for source chain: %s", requestBody.SourceChainID)
	}

	treasuryAddress, err := solanawallet.PublicKeyFromAddress(solanaSrcConfig.TreasuryAddress)
	if err != nil {
		return nil, fmt.Errorf("invalid treasury address in config. err: %w", err)
	}

	senderAddress, err := solanawallet.PublicKeyFromAddress(requestBody.SenderAddr)
	if err != nil {
		return nil, fmt.Errorf("invalid sender address in request body. err: %w", err)
	}

	if len(requestBody.Transactions) == 0 {
		return nil, fmt.Errorf("no valid transactions in request")
	}

	sendTxChainConfig, err := c.solanaSendTxChainConfig(requestBody.SourceChainID, currencyID)
	if err != nil {
		return nil, err
	}

	sendTxChainConfig.TreasuryAddress = treasuryAddress

	txSender := solTxSender.NewTxSender(txProvider, &sendTxChainConfig)

	txReceivers := make([]solTxSender.BridgingTxReceiver, 0, len(requestBody.Transactions))

	for _, tx := range requestBody.Transactions {
		tokenID := tx.TokenID
		if tokenID == 0 {
			tokenID = currencyID
		}

		txReceivers = append(txReceivers, solTxSender.BridgingTxReceiver{
			Address: tx.Addr,
			TokenAmount: solanawallet.TokenAmount{
				TokenID: tokenID,
				Amount:  tx.Amount,
			},
		})
	}

	txDto := solTxSender.BridgeRequestDto{
		Ctx:          ctx,
		ProgramID:    solana.MustPublicKeyFromBase58(solanaSrcConfig.ChainSpecific.ProgramID),
		DstChainID:   requestBody.DestinationChainID,
		SenderAddr:   requestBody.SenderAddr,
		Receivers:    txReceivers,
		BridgingFee:  requestBody.BridgingFee,
		OperationFee: requestBody.OperationFee,
	}

	latestBlockHashAndExpiry, err := txProvider.GetLatestBlockhashAndExpiry(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get latest blockhash. err: %w", err)
	}

	tx, err := txSender.CreateTx(
		ctx, senderAddress, solTxSender.InstructionTypeBridgingRequest, latestBlockHashAndExpiry.Blockhash, txDto,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create solana transaction. err: %w", err)
	}

	txBytes, err := solanawallet.MarshalTransaction(tx)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal tx: %w", err)
	}

	txFee, err := solanatx.TxFeeLamports(tx)
	if err != nil {
		return nil, fmt.Errorf("failed to calculate tx fee: %w", err)
	}

	bridgeTokenID := requestBody.Transactions[0].TokenID
	if bridgeTokenID == 0 {
		bridgeTokenID = currencyID
	}

	var tokenAmount uint64
	if bridgeTokenID != currencyID {
		tokenAmount = requestBody.Transactions[0].Amount
	}

	return commonResponse.NewCreateSolanaBridgingTxFullResponse(
		base64.StdEncoding.EncodeToString(txBytes),
		latestBlockHashAndExpiry.Blockhash.String(),
		latestBlockHashAndExpiry.LastValidBlockHeight,
		txFee,
		requestBody.BridgingFee,
		requestBody.OperationFee,
		tokenAmount,
		bridgeTokenID,
	), nil
}

func (c *SkylineTxControllerImpl) solanaSendTxChainConfig(
	srcChainID string, currencyID uint16) (solTxSender.ChainConfig, error) {
	minBridgingFee, found := c.appConfig.SkylineBridgingSettings.GetMinBridgingFee(srcChainID, false)
	if !found {
		return solTxSender.ChainConfig{}, fmt.Errorf("no minimal bridging fee for chain: %s", srcChainID)
	}

	operationFeeBigInt, found := c.appConfig.SkylineBridgingSettings.MinOperationFee[srcChainID]
	if !found {
		return solTxSender.ChainConfig{}, fmt.Errorf("no min operation fee for chain: %s", srcChainID)
	}

	var minAmountToBridge uint64

	minAmount, found := c.appConfig.SkylineBridgingSettings.MinColCoinsAllowedToBridge[srcChainID]
	if !found || minAmount.Sign() == 0 {
		return solTxSender.ChainConfig{}, fmt.Errorf("no min value to bridge for source chain: %s", srcChainID)
	}

	minAmountToBridge = minAmount.Uint64()

	return solTxSender.ChainConfig{
		MinAmountToBridge:     minAmountToBridge,
		MinFeeForBridging:     minBridgingFee,
		MinOperationFeeAmount: operationFeeBigInt.Uint64(),
		CurrencyTokenID:       currencyID,
	}, nil
}

func (c *SkylineTxControllerImpl) createTx(
	ctx context.Context, currencyID uint16, requestBody commonRequest.CreateBridgingTxRequest,
) (
	*sendtx.TxInfo, *sendtx.BridgingRequestMetadata, error,
) {
	cacheUtxosTransformer := utils.GetUtxosTransformer(requestBody, c.appConfig, c.usedUtxoCacher)

	bridgingAddress, err := c.getAddressToBridgeTo(ctx, currencyID, requestBody)
	if err != nil {
		return nil, nil, err
	}

	txSender, receivers, err := c.getTxSenderAndReceivers(requestBody, cacheUtxosTransformer)
	if err != nil {
		return nil, nil, err
	}

	txInfo, metadata, err := txSender.CreateBridgingTx(
		ctx,
		sendtx.BridgingTxDto{
			SrcChainID:             requestBody.SourceChainID,
			DstChainID:             requestBody.DestinationChainID,
			SenderAddr:             requestBody.SenderAddr,
			SenderAddrPolicyScript: requestBody.SenderAddrPolicyScript,
			Receivers:              receivers,
			BridgingAddress:        bridgingAddress,
			BridgingFee:            requestBody.BridgingFee,
			OperationFee:           requestBody.OperationFee,
		},
	)
	if err != nil {
		c.logger.Error("failed to build tx", "err", err)

		if errors.Is(err, wallet.ErrUTXOsCouldNotSelect) {
			err = errors.New("not enough funds for the transaction")
		}

		return nil, nil, fmt.Errorf("failed to build tx: %w", err)
	}

	if cacheUtxosTransformer != nil {
		cacheUtxosTransformer.UpdateUtxos(txInfo.ChosenInputs.Inputs)
	}

	return txInfo, metadata, nil
}

func (c *SkylineTxControllerImpl) calculateTxFee(
	ctx context.Context,
	currencyID uint16,
	requestBody commonRequest.CreateBridgingTxRequest) (
	*sendtx.TxFeeInfo,
	*sendtx.BridgingRequestMetadata,
	error,
) {
	// Get bridging address
	bridgingAddress, err := utils.GetAddressToBridgeTo(
		ctx,
		c.appConfig.OracleAPI.URL,
		c.appConfig.OracleAPI.APIKey,
		requestBody.SourceChainID,
		utils.ContainsNativeTokens(currencyID, requestBody),
	)
	if err != nil {
		return nil, nil, err
	}

	// Setup transaction components
	txSender, receivers, err := c.getTxSenderAndReceivers(
		requestBody, utils.GetUtxosTransformer(requestBody, c.appConfig, c.usedUtxoCacher))
	if err != nil {
		return nil, nil, err
	}

	// Calculate transaction fee
	txFeeInfo, metadata, err := txSender.CalculateBridgingTxFee(
		ctx,
		sendtx.BridgingTxDto{
			SrcChainID:             requestBody.SourceChainID,
			DstChainID:             requestBody.DestinationChainID,
			SenderAddr:             requestBody.SenderAddr,
			SenderAddrPolicyScript: requestBody.SenderAddrPolicyScript,
			Receivers:              receivers,
			BridgingAddress:        bridgingAddress.Address,
			BridgingFee:            requestBody.BridgingFee,
			OperationFee:           requestBody.OperationFee,
		},
	)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to calculate tx fee: %w", err)
	}

	return txFeeInfo, metadata, nil
}

func (c *SkylineTxControllerImpl) getTxSenderAndReceivers(
	requestBody commonRequest.CreateBridgingTxRequest,
	utxosTransformer sendtx.IUtxosTransformer,
) (
	*sendtx.TxSender, []sendtx.BridgingTxReceiver, error,
) {
	txSenderChainsConfig, err := c.appConfig.ToSendTxChainConfigs()
	if err != nil {
		return nil, nil, fmt.Errorf("failed to generate configuration")
	}

	txSender := sendtx.NewTxSender(
		txSenderChainsConfig,
		sendtx.WithUtxosTransformer(utxosTransformer),
		sendtx.WithMinAmountToBridge(c.appConfig.SkylineBridgingSettings.MinUtxoChainValue[requestBody.SourceChainID]),
	)

	receivers := make([]sendtx.BridgingTxReceiver, len(requestBody.Transactions))
	for i, tx := range requestBody.Transactions {
		receivers[i] = sendtx.BridgingTxReceiver{
			Addr:    tx.Addr,
			Amount:  tx.Amount,
			TokenID: tx.TokenID,
		}
	}

	return txSender, receivers, nil
}

func (c *SkylineTxControllerImpl) getLockedAmountOfTokens(
	w http.ResponseWriter,
	r *http.Request,
) {
	c.logger.Debug("get amount of locked tokens", "url", r.URL)

	// Check cache first
	if c.getLockedTokensCache != nil {
		cachedResponse, found := c.getLockedTokensCache.Get(getLockedTokensCacheKeyName)
		if found {
			c.logger.Debug("getBalance request returned cached response")

			utils.WriteResponse(w, r, http.StatusOK, cachedResponse, c.logger)

			return
		}
	}

	calculateLockedTokens := func(cfg *core.CardanoChainConfig) (map[uint16]map[string]string, error) {
		// Get all bridging addresses
		bridgingAddresses, err := utils.GetAllBridgingAddress(
			r.Context(),
			c.appConfig.OracleAPI.URL,
			c.appConfig.OracleAPI.APIKey,
			cfg.ChainID,
		)
		if err != nil {
			return nil, err
		}

		txProviderCardano, err := cfg.ChainSpecific.CreateTxProvider()
		if err != nil {
			return nil, fmt.Errorf("failed to create tx provider. err: %w", err)
		}

		tokenNames := map[string]uint16{}

		currencyID, err := c.appConfig.SkylineBridgingSettings.GetCurrencyID(cfg.ChainID)
		if err != nil {
			return nil, err
		}

		chainTokens, err := c.appConfig.SkylineBridgingSettings.GetTokens(cfg.ChainID)
		if err != nil {
			return nil, err
		}

		for tokID, tok := range chainTokens {
			token, err := wallet.NewTokenWithFullNameTry(tok.ChainSpecific)
			if err != nil {
				continue
			}

			tokenNames[token.String()] = tokID
		}

		// First accumulate per-address → token → big.Int
		perAddr := map[string]map[uint16]*big.Int{}

		ensure := func(addr string, token uint16) {
			if _, ok := perAddr[addr]; !ok {
				perAddr[addr] = map[uint16]*big.Int{}
			}

			if _, ok := perAddr[addr][token]; !ok {
				perAddr[addr][token] = big.NewInt(0)
			}
		}

		for _, addr := range bridgingAddresses.Addresses {
			utxos, err := infracommon.ExecuteWithRetry(r.Context(), func(ctx context.Context) ([]wallet.Utxo, error) {
				return txProviderCardano.GetUtxos(ctx, addr)
			})
			if err != nil {
				return nil, fmt.Errorf("failed to get utxos from chain. err: %w", err)
			}

			for _, utxo := range utxos {
				// ADA
				ensure(addr, currencyID)
				perAddr[addr][currencyID].Add(
					perAddr[addr][currencyID],
					new(big.Int).SetUint64(utxo.Amount),
				)

				for _, tkn := range utxo.Tokens {
					name := tkn.TokenName()

					tokID, ok := tokenNames[name]
					if !ok {
						continue
					}

					ensure(addr, tokID)

					perAddr[addr][tokID].Add(perAddr[addr][tokID], new(big.Int).SetUint64(tkn.Amount))
				}
			}
		}

		// Transpose to token → address → string
		out := map[uint16]map[string]string{}

		for addr, tokens := range perAddr {
			for token, amt := range tokens {
				if _, ok := out[token]; !ok {
					out[token] = map[string]string{}
				}

				out[token][addr] = amt.String()
			}
		}

		return out, nil
	}

	// Calculate locked tokens for all chains
	response := commonResponse.NewLockedTokensResponse(map[string]map[uint16]map[string]string{})

	for chainID, chainCfg := range c.appConfig.CardanoChains {
		subResponse, err := calculateLockedTokens(chainCfg)
		if err != nil {
			utils.WriteErrorResponse(w, r, http.StatusBadRequest, err, c.logger)

			return
		}

		response.Chains[chainID] = subResponse
	}

	// Cache the response
	if c.getLockedTokensCache != nil {
		c.getLockedTokensCache.SetWithTTL(
			getLockedTokensCacheKeyName,
			response,
			1,
			getLockedTokensCacheDuration)
	}

	utils.WriteResponse(w, r, http.StatusOK, response, c.logger)
}

// @Summary Get bridging addresses  specific chain
// @Description Returns all bridging addresses for the given chain ID
// @Tags CardanoTx
// @Produce json
// @Param chainId query string true "Chain ID"
// @Success 200 {object} response.AllBridgingAddressesResponse "OK - Returns bridging addresses."
// @Failure 400 {object} response.ErrorResponse "Bad Request – chainId is missing from the query or invalid, or the bridging addresses could not be retrieved."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Security ApiKeyAuth
// @Router /CardanoTx/GetBridgingAddresses [get]
func (c *SkylineTxControllerImpl) getBridgingAddresses(w http.ResponseWriter, r *http.Request) {
	c.logger.Debug("getBridgingAddresses request", "url", r.URL)

	queryValues := r.URL.Query()

	chainIDArr, exists := queryValues["chainId"]
	if !exists || len(chainIDArr) == 0 {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			errors.New("chainId missing from query"), c.logger)

		return
	}

	chainID := chainIDArr[0]

	bridgingAddresses, err := utils.GetAllBridgingAddress(
		r.Context(),
		c.appConfig.OracleAPI.URL,
		c.appConfig.OracleAPI.APIKey,
		chainID,
	)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("get all bridging addresses: %w", err), c.logger)

		return
	}

	utils.WriteResponse(
		w, r, http.StatusOK,
		bridgingAddresses, c.logger)
}

// @Summary Get latest slot for a Cardano chain
// @Description Returns the current tip slot for the given chain ID using the chain's configured tx provider (Ogmios/Blockfrost/socket).
// @Tags CardanoTx
// @Produce json
// @Param chainId query string true "Chain ID"
// @Success 200 {object} response.LatestSlotResponse "OK - Returns the latest slot."
// @Failure 400 {object} response.ErrorResponse "Bad Request – chainId is missing or the tip could not be retrieved."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Security ApiKeyAuth
// @Router /CardanoTx/GetLatestSlot [get]
func (c *SkylineTxControllerImpl) getLatestSlot(w http.ResponseWriter, r *http.Request) {
	utils.HandleGetLatestSlot(w, r, c.appConfig, c.logger)
}

// @Summary Get address balance for a Cardano-family chain
// @Description Returns native lovelace and aggregated native-asset balances for the given address
// @Tags CardanoTx
// @Produce json
// @Param chainId query string true "Cardano chain ID (cardano, prime, vector)"
// @Param address query string true "Bech32 address on that chain"
// @Success 200 {object} response.AddressBalanceResponse "OK - Address balance."
// @Failure 400 {object} response.ErrorResponse "Bad Request – missing/invalid query params or balance lookup failed."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Security ApiKeyAuth
// @Router /CardanoTx/GetBalance [get]
//
//nolint:dupl
func (c *SkylineTxControllerImpl) getBalance(w http.ResponseWriter, r *http.Request) {
	c.logger.Debug("getBalance request", "url", r.URL)

	queryValues := r.URL.Query()

	chainIDArr, exists := queryValues["chainId"]
	if !exists || len(chainIDArr) == 0 || strings.TrimSpace(chainIDArr[0]) == "" {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			errors.New("chainId missing from query"), c.logger)

		return
	}

	addressArr, exists := queryValues["address"]
	if !exists || len(addressArr) == 0 || strings.TrimSpace(addressArr[0]) == "" {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			errors.New("address missing from query"), c.logger)

		return
	}

	chainID := strings.TrimSpace(chainIDArr[0])
	address := strings.TrimSpace(addressArr[0])

	if !common.IsCardanoChainID(chainID) {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("unsupported chainId for GetBalance: %s", chainID), c.logger)

		return
	}

	cfg, exists := c.appConfig.CardanoChains[chainID]
	if !exists || cfg == nil || !cfg.IsEnabled {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("chain is not configured or disabled: %s", chainID), c.logger)

		return
	}

	if !cardanotx.IsValidOutputAddress(address, cfg.NetworkID) {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("invalid address for chain %s", chainID), c.logger)

		return
	}

	balance, err := utils.FetchCardanoAddressBalance(r.Context(), cfg, address)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("get balance: %w", err), c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, balance, c.logger)
}

func (c *SkylineTxControllerImpl) getAddressToBridgeTo(
	ctx context.Context,
	currencyID uint16,
	requestBody commonRequest.CreateBridgingTxRequest,
) (string, error) {
	chainID := requestBody.SourceChainID
	containsNativeTokens := utils.ContainsNativeTokens(currencyID, requestBody)

	if c.appConfig.Settings.UseOracleForBridgingAddressRetrieval {
		response, err := utils.GetAddressToBridgeTo(
			ctx,
			c.appConfig.OracleAPI.URL,
			c.appConfig.OracleAPI.APIKey,
			chainID,
			containsNativeTokens,
		)
		if err != nil {
			return "", err
		}

		return response.Address, nil
	}

	addressesResponse, err := utils.GetAllBridgingAddress(
		ctx, c.appConfig.OracleAPI.URL, c.appConfig.OracleAPI.APIKey, chainID)
	if err != nil {
		return "", fmt.Errorf("failed to retrieve bridging addresses: %w", err)
	}
	// if there are native tokens to bridge, just return the first address (this is by design)
	if containsNativeTokens {
		return addressesResponse.Addresses[0], nil
	}

	txProvider, err := c.appConfig.CardanoChains[chainID].ChainSpecific.CreateTxProvider()
	if err != nil {
		return "", fmt.Errorf("failed to create tx provider: %w", err)
	}

	// Choose address with the lowest lovelace balance
	choosenIdx, lowestBalance := uint8(0), uint64(math.MaxUint64)

	for i, addr := range addressesResponse.Addresses {
		utxos, err := infracommon.ExecuteWithRetry(ctx, func(ctx context.Context) ([]wallet.Utxo, error) {
			return txProvider.GetUtxos(ctx, addr)
		})
		if err != nil {
			return "", fmt.Errorf("failed to retrieve utxos for %s: %w", addr, err)
		}

		sum := uint64(0)
		for _, utxo := range utxos {
			sum += utxo.Amount
		}

		if lowestBalance > sum {
			choosenIdx, lowestBalance = uint8(i), sum
		}
	}

	return addressesResponse.Addresses[choosenIdx], nil
}

func normalizeAddr(addr string) string {
	addr = strings.ToLower(addr)

	return strings.TrimPrefix(addr, "0x")
}
