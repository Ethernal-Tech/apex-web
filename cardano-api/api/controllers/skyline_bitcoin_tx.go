package controllers

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"net/http"

	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/txbuilder"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	commonRequest "github.com/Ethernal-Tech/cardano-api/api/model/common/request"
	commonResponse "github.com/Ethernal-Tech/cardano-api/api/model/common/response"
	"github.com/Ethernal-Tech/cardano-api/api/utils"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	cardanotx "github.com/Ethernal-Tech/cardano-api/cardano"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/wire/v2"
	goEthCommon "github.com/ethereum/go-ethereum/common"
)

// maxBitcoinFeeRate is the highest fee rate, in sat/vB, a deposit is created with (same as in apex-bridge cli)
const maxBitcoinFeeRate = 500

var errNotEnoughBitcoinFunds = errors.New("not enough funds for the transaction")

// @Summary Get fees required for a bridging transaction from Bitcoin
// @Description Returns the network, bridging and operation fee, in satoshis, paid on top of the bridged amount.
// @Tags CardanoTx
// @Accept json
// @Produce json
// @Param data body commonRequest.CreateBitcoinBridgingTxRequest true "Bridging transaction data"
// @Success 200 {object} commonResponse.BridgingTxFeeResponse "OK - Returns calculated fees."
// @Failure 400 {object} commonResponse.ErrorResponse "Bad Request – Validation error or not enough funds."
// @Failure 401 {object} commonResponse.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} commonResponse.ErrorResponse "Internal server error"
// @Security ApiKeyAuth
// @Router /CardanoTx/GetBitcoinBridgingTxFee [POST]
func (c *SkylineTxControllerImpl) getBitcoinBridgingTxFee(w http.ResponseWriter, r *http.Request) {
	requestBody, tx, ok := c.handleBitcoinRequest(w, r)
	if !ok {
		return
	}

	utils.WriteResponse(w, r, http.StatusOK, commonResponse.NewBridgingTxFeeResponse(
		uint64(tx.Fee), requestBody.BridgingFee, requestBody.OperationFee), c.logger) //nolint:gosec
}

// @Summary Create a bridging transaction from Bitcoin
// @Description Builds a deposit as an unsigned PSBT, which the sender's wallet signs and Bitcoin/SubmitTx broadcasts.
// @Tags CardanoTx
// @Accept json
// @Produce json
// @Param data body commonRequest.CreateBitcoinBridgingTxRequest true "Bridging transaction data"
// @Success 200 {object} commonResponse.CreateBitcoinBridgingTxFullResponse "OK - PSBT, fees and amount."
// @Failure 400 {object} commonResponse.ErrorResponse "Bad Request – Validation error or not enough funds."
// @Failure 401 {object} commonResponse.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} commonResponse.ErrorResponse "Internal server error"
// @Security ApiKeyAuth
// @Router /CardanoTx/CreateBitcoinBridgingTx [POST]
func (c *SkylineTxControllerImpl) createBitcoinBridgingTx(w http.ResponseWriter, r *http.Request) {
	requestBody, tx, ok := c.handleBitcoinRequest(w, r)
	if !ok {
		return
	}

	psbt, err := tx.Base64()
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusInternalServerError, fmt.Errorf("failed to encode psbt: %w", err), c.logger)

		return
	}

	receiver := requestBody.Transactions[0]

	utils.WriteResponse(w, r, http.StatusOK, commonResponse.NewCreateBitcoinBridgingTxFullResponse(
		commonResponse.BitcoinTransactionResponse{
			Psbt:       psbt,
			InputCount: len(tx.Packet.Inputs),
			TxFee:      fmt.Sprintf("%d", tx.Fee),
			FeeRate:    float64(tx.FeeRate),
		},
		requestBody.BridgingFee, requestBody.OperationFee, receiver.Amount, receiver.TokenID,
	), c.logger)
}

// handleBitcoinRequest reads and validates the request and builds the deposit. If it returns false,
// the error response is already written
func (c *SkylineTxControllerImpl) handleBitcoinRequest(w http.ResponseWriter, r *http.Request) (
	*commonRequest.CreateBitcoinBridgingTxRequest, *btcsendtx.Tx, bool,
) {
	requestBody, ok := utils.DecodeModel[commonRequest.CreateBitcoinBridgingTxRequest](w, r, c.logger)
	if !ok {
		return nil, nil, false
	}

	c.logger.Debug("bitcoin bridging request", "body", requestBody, "url", r.URL)

	dto, err := c.validateAndFillOutBitcoinRequest(&requestBody)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("validation error. err: %w", err), c.logger)

		return nil, nil, false
	}

	tx, err := c.createBitcoinTx(r.Context(), requestBody.SourceChainID, dto)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errNotEnoughBitcoinFunds) {
			status = http.StatusBadRequest
		}

		utils.WriteErrorResponse(w, r, status, err, c.logger)

		return nil, nil, false
	}

	return &requestBody, tx, true
}

// validateAndFillOutBitcoinRequest applies the rules by which the oracle accepts a deposit (otherwise it is
// refunded, minus fees), fills out the default fees and rounds the amount down to what the destination chain
// can pay out. The result has everything but the bridging address
func (c *SkylineTxControllerImpl) validateAndFillOutBitcoinRequest(
	requestBody *commonRequest.CreateBitcoinBridgingTxRequest,
) (dto btcsendtx.BridgingTxDto, err error) {
	settings := c.appConfig.SkylineBridgingSettings
	srcChainID, dstChainID := requestBody.SourceChainID, requestBody.DestinationChainID

	srcConfig := c.appConfig.GetBitcoinChainConfig(srcChainID)
	if srcConfig == nil {
		return dto, fmt.Errorf("origin chain not registered: %v", srcChainID)
	}

	dto.Network = srcConfig.ChainSpecific.Network
	dto.SenderAddr = requestBody.SenderAddr
	dto.MaxFeeRate = maxBitcoinFeeRate

	keys, err := bitcointx.NewSenderKeys(requestBody.SenderAddr, requestBody.SenderPublicKey, dto.Network)
	if err != nil {
		return dto, err
	}

	dto.SenderTaprootKey, dto.SenderRedeemScript = keys.TaprootKey, keys.RedeemScript

	if len(requestBody.Transactions) != 1 {
		return dto, fmt.Errorf("a bitcoin deposit has exactly one receiver, found: %d", len(requestBody.Transactions))
	}

	currencyID, err := settings.GetCurrencyID(srcChainID)
	if err != nil {
		return dto, err
	}

	receiver := &requestBody.Transactions[0]
	if receiver.TokenID == 0 {
		receiver.TokenID = currencyID
	}

	if receiver.TokenID != currencyID {
		return dto, fmt.Errorf("only the currency can be bridged from bitcoin, tokenID: %d", receiver.TokenID)
	}

	if _, err := settings.GetTokenPair(srcChainID, dstChainID, receiver.TokenID); err != nil {
		return dto, err
	}

	if err := c.validateBitcoinDepositReceiver(dstChainID, receiver.Addr); err != nil {
		return dto, err
	}

	dto.Receiver, err = bitcointx.ReceiverToNote(dstChainID, receiver.Addr)
	if err != nil {
		return dto, err
	}

	dto.DstChainID, err = c.appConfig.ChainIDs.ToChainIDNum(dstChainID)
	if err != nil {
		return dto, err
	}

	if err := fillOutBitcoinAmounts(settings, requestBody); err != nil {
		return dto, err
	}

	dto.Amount = receiver.Amount
	dto.BridgingFee = requestBody.BridgingFee
	dto.OperationFee = requestBody.OperationFee

	for _, utxo := range requestBody.SkipUtxos {
		hash, err := chainhash.NewHashFromStr(utxo.Hash)
		if err != nil {
			return dto, fmt.Errorf("invalid hash in skipUtxos: %w", err)
		}

		dto.ExcludedUtxos = append(dto.ExcludedUtxos, *wire.NewOutPoint(hash, utxo.Index))
	}

	return dto, nil
}

func (c *SkylineTxControllerImpl) validateBitcoinDepositReceiver(dstChainID, addr string) error {
	cardanoConfig, ethConfig, solanaConfig := c.appConfig.GetChainConfig(dstChainID)

	switch {
	case cardanoConfig != nil:
		if !cardanotx.IsValidReceiverAddress(addr, cardanoConfig.NetworkID) {
			return fmt.Errorf("invalid receiver address: %s", addr)
		}

		if normalizeAddr(addr) == normalizeAddr(cardanoConfig.BridgingAddresses.FeeAddress) {
			return fmt.Errorf("fee address can not be used as receiver address: %s", addr)
		}
	case ethConfig != nil:
		if !goEthCommon.IsHexAddress(addr) {
			return fmt.Errorf("invalid receiver address: %s", addr)
		}

		if normalizeAddr(addr) == normalizeAddr(common.EthZeroAddr) {
			return common.ErrZeroDestinationAddress
		}
	case solanaConfig != nil:
		if !common.IsValidSolanaReceiverAddress(addr) {
			return fmt.Errorf("invalid receiver address: %s", addr)
		}
	default:
		return fmt.Errorf("destination chain not registered: %v", dstChainID)
	}

	return nil
}

func fillOutBitcoinAmounts(
	settings core.SkylineBridgingSettings, requestBody *commonRequest.CreateBitcoinBridgingTxRequest,
) error {
	srcChainID, dstChainID := requestBody.SourceChainID, requestBody.DestinationChainID
	receiver := &requestBody.Transactions[0]

	if common.IsCardanoChainID(dstChainID) {
		receiver.Amount -= receiver.Amount % common.SatsPerDfm
	}

	minAmount, err := utils.GetMinColoredCoinsAllowedToBridge(srcChainID, dstChainID, settings)
	if err != nil {
		return err
	}

	amount := new(big.Int).SetUint64(receiver.Amount)
	if amount.Cmp(minAmount) < 0 {
		return fmt.Errorf("amount is below minimum value: %d, min: %v", receiver.Amount, minAmount)
	}

	minBridgingFee, found := settings.GetMinBridgingFee(srcChainID, false)
	if !found {
		return fmt.Errorf("no minimal fee for chain: %s", srcChainID)
	}

	minOperationFee, found := settings.MinOperationFee[srcChainID]
	if !found {
		return fmt.Errorf("no min operation fee for chain: %s", srcChainID)
	}

	// this is just convenient way to setup default fees
	if requestBody.BridgingFee == 0 {
		requestBody.BridgingFee = minBridgingFee
	}

	if requestBody.OperationFee == 0 {
		requestBody.OperationFee = minOperationFee.Uint64()
	}

	if requestBody.BridgingFee < minBridgingFee {
		return fmt.Errorf("bridging fee is less than minimum: %d, min: %d", requestBody.BridgingFee, minBridgingFee)
	}

	if requestBody.OperationFee < minOperationFee.Uint64() {
		return fmt.Errorf("operation fee is less than minimum: %d, min: %v", requestBody.OperationFee, minOperationFee)
	}

	if requestBody.BridgingFee > btcsendtx.MaxFee || requestBody.OperationFee > btcsendtx.MaxFee {
		return fmt.Errorf("a fee is greater than maximum allowed: %d", uint64(btcsendtx.MaxFee))
	}

	// the limits apply to everything the deposit pays, fees included
	total := amount.Add(amount, new(big.Int).SetUint64(requestBody.BridgingFee+requestBody.OperationFee))

	maxSats := new(big.Int).SetUint64(settings.BitcoinMaxAmountAllowedToBridgeSats[srcChainID])
	if maxSats.Sign() == 0 {
		return fmt.Errorf("no maximum amount allowed to bridge for chain: %s", srcChainID)
	}

	if total.Cmp(maxSats) > 0 {
		return fmt.Errorf("amount with fees is greater than maximum allowed: %v, max: %v", total, maxSats)
	}

	maxWei, ok := new(big.Int).SetString(settings.MaxAmountAllowedToBridge, 10)
	if !ok {
		return fmt.Errorf("failed to parse MaxAmountAllowedToBridge as big.Int")
	}

	if maxWei.Sign() > 0 && common.SatsToWei(total).Cmp(maxWei) > 0 {
		return fmt.Errorf("amount with fees is greater than maximum allowed: %v, max wei: %v", total, maxWei)
	}

	return nil
}

func (c *SkylineTxControllerImpl) createBitcoinTx(
	ctx context.Context, srcChainID string, dto btcsendtx.BridgingTxDto,
) (*btcsendtx.Tx, error) {
	bridgingAddress, err := utils.GetAddressToBridgeTo(
		ctx, c.appConfig.OracleAPI.URL, c.appConfig.OracleAPI.APIKey, srcChainID, false)
	if err != nil {
		return nil, fmt.Errorf("failed to retrieve bridging address: %w", err)
	}

	dto.BridgeAddr = bridgingAddress.Address

	tx, err := btcsendtx.CreateBridgingTx(
		ctx, c.appConfig.GetBitcoinChainConfig(srcChainID).ChainSpecific.TxProvider, dto)
	if err != nil {
		c.logger.Error("failed to build bitcoin tx", "err", err)

		if errors.Is(err, txbuilder.ErrInsufficientFunds) {
			return nil, errNotEnoughBitcoinFunds
		}

		return nil, fmt.Errorf("failed to build tx: %w", err)
	}

	return tx, nil
}

// validateBitcoinPayout checks a receiver on Bitcoin and returns the satoshis it gets. The oracle refunds a
// request with a receiver that can not be paid
func (c *SkylineTxControllerImpl) validateBitcoinPayout(
	requestBody *commonRequest.CreateBridgingTxRequest, btcConfig *core.BitcoinChainConfig,
	receiver commonRequest.CreateBridgingTxTransactionRequest, tokenPair *core.TokenPair,
	srcCurrencyID, dstCurrencyID uint16,
) (uint64, error) {
	if tokenPair.DestinationTokenID != dstCurrencyID || tokenPair.SourceTokenID == srcCurrencyID {
		return 0, fmt.Errorf("only wrapped bitcoin can be bridged to %s. receiver: %v",
			requestBody.DestinationChainID, receiver)
	}

	minAmount, err := utils.GetMinColoredCoinsAllowedToBridge(
		requestBody.SourceChainID, requestBody.DestinationChainID, c.appConfig.SkylineBridgingSettings)
	if err != nil {
		return 0, err
	}

	amount := new(big.Int).SetUint64(receiver.Amount)
	if amount.Cmp(minAmount) < 0 {
		return 0, fmt.Errorf(
			"found an value below minimum value in receivers, receiver: %v. min: %v", receiver, minAmount)
	}

	var sats *big.Int

	if common.IsSolanaChainID(requestBody.SourceChainID) {
		if sats = common.LamportsToSatsCeil(amount); common.SatsToLamports(sats).Cmp(amount) != 0 {
			return 0, fmt.Errorf("amount is not a whole number of satoshis. receiver: %v", receiver)
		}
	} else {
		sats = common.DfmToSats(amount)
	}

	if !sats.IsInt64() {
		return 0, fmt.Errorf("amount is too large. receiver: %v", receiver)
	}

	err = bitcointx.ValidatePayout(receiver.Addr, sats.Int64(), btcConfig.ChainSpecific.Network)
	if err != nil {
		return 0, fmt.Errorf("found an invalid receiver in request body. receiver: %v, err: %w", receiver, err)
	}

	return sats.Uint64(), nil
}

// parseBitcoinDeposit checks that the tx is a deposit to the bridging address
func parseBitcoinDeposit(
	tx *wire.MsgTx, bridgingAddr string, btcConfig *core.BitcoinChainConfig,
) error {
	script, err := btcwallet.PkScriptFromAddress(bridgingAddr, btcConfig.ChainSpecific.Network)
	if err != nil {
		return fmt.Errorf("invalid bridging address: %w", err)
	}

	_, err = btcsendtx.ParseDeposit(tx, [][]byte{script}, nil)

	return err
}
