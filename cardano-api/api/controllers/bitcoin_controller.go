package controllers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Ethernal-Tech/bitcoin-infrastructure/provider"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	commonRequest "github.com/Ethernal-Tech/cardano-api/api/model/common/request"
	"github.com/Ethernal-Tech/cardano-api/api/model/common/response"
	"github.com/Ethernal-Tech/cardano-api/api/utils"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/wire/v2"
	cache "github.com/dgraph-io/ristretto"
	"github.com/hashicorp/go-hclog"
	"golang.org/x/sync/singleflight"
)

const (
	// same purpose as the Solana ones: the load on the public API does not depend on the number of users
	bitcoinBalanceCacheDuration       = 10 * time.Second
	bitcoinConfirmationsCacheDuration = 30 * time.Second
	bitcoinRequestTimeout             = 20 * time.Second
)

// BitcoinControllerImpl gives the frontends what they need from a Bitcoin chain, through the chain's
// rate-limited tx provider
type BitcoinControllerImpl struct {
	appConfig *core.AppConfig
	cache     *cache.Cache
	flight    singleflight.Group
	logger    hclog.Logger
}

var _ core.APIController = (*BitcoinControllerImpl)(nil)

func NewBitcoinController(appConfig *core.AppConfig, logger hclog.Logger) *BitcoinControllerImpl {
	responseCache, err := cache.NewCache(&cache.Config{
		NumCounters: 100_000, // recommended: 10x the number of items you expect to store
		MaxCost:     10_000,  // every entry costs 1, so at most 10k addresses and txs
		BufferItems: 64,
	})
	if err != nil {
		logger.Warn("can't initialise a new cache", "err", err)
	}

	return &BitcoinControllerImpl{
		appConfig: appConfig,
		cache:     responseCache,
		logger:    logger,
	}
}

func (*BitcoinControllerImpl) GetPathPrefix() string {
	return "Bitcoin"
}

func (c *BitcoinControllerImpl) GetEndpoints() []*core.APIEndpoint {
	return []*core.APIEndpoint{
		{Path: getBalancePath, Method: http.MethodGet, Handler: c.getBalance},
		{Path: "GetTxConfirmations", Method: http.MethodGet, Handler: c.getTxConfirmations},
		{Path: "SubmitTx", Method: http.MethodPost, Handler: c.submitTx},
	}
}

// @Summary Get address balance for a Bitcoin chain
// @Description Returns the confirmed and the pending balance in satoshis. Responses are cached per address for a few seconds.
// @Tags Bitcoin
// @Produce json
// @Param chainId query string true "Bitcoin chain ID"
// @Param address query string true "Bitcoin address"
// @Success 200 {object} response.BitcoinAddressBalanceResponse "OK - Address balance."
// @Failure 400 {object} response.ErrorResponse "Bad Request – missing/invalid query params or unsupported chain."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} response.ErrorResponse "Internal server error – the balance lookup failed."
// @Security ApiKeyAuth
// @Router /Bitcoin/GetBalance [get]
func (c *BitcoinControllerImpl) getBalance(w http.ResponseWriter, r *http.Request) {
	c.logger.Debug("getBalance request", "url", r.URL)

	query := r.URL.Query()
	address := strings.TrimSpace(query.Get("address"))

	chainConfig, err := c.resolveChain(query.Get("chainId"))
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusBadRequest, err, c.logger)

		return
	}

	if _, err := btcwallet.PkScriptFromAddress(address, chainConfig.ChainSpecific.Network); err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest,
			fmt.Errorf("invalid address for chain %s: %w", chainConfig.ChainID, err), c.logger)

		return
	}

	balance, err := c.cached(
		r.Context(), "balance/"+chainConfig.ChainID+"/"+address, bitcoinBalanceCacheDuration,
		func(ctx context.Context) (any, error) {
			return fetchBitcoinBalance(ctx, chainConfig, address)
		})
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusInternalServerError, fmt.Errorf("get balance: %w", err), c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, balance, c.logger)
}

// @Summary Get the number of confirmations of a Bitcoin transaction
// @Description Returns 0 for a transaction that is not in a block, also when the network does not know it. The number can go down when the chain reorganizes. Responses are cached per transaction for some seconds.
// @Tags Bitcoin
// @Produce json
// @Param chainId query string true "Bitcoin chain ID"
// @Param txHash query string true "Transaction hash"
// @Success 200 {object} response.BitcoinTxConfirmationsResponse "OK - Number of confirmations."
// @Failure 400 {object} response.ErrorResponse "Bad Request – missing/invalid query params or unsupported chain."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} response.ErrorResponse "Internal server error – the lookup failed."
// @Security ApiKeyAuth
// @Router /Bitcoin/GetTxConfirmations [get]
func (c *BitcoinControllerImpl) getTxConfirmations(w http.ResponseWriter, r *http.Request) {
	c.logger.Debug("getTxConfirmations request", "url", r.URL)

	query := r.URL.Query()

	chainConfig, err := c.resolveChain(query.Get("chainId"))
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusBadRequest, err, c.logger)

		return
	}

	// NewHashFromStr pads a shorter string
	rawTxHash := strings.TrimSpace(query.Get("txHash"))

	txHash, err := chainhash.NewHashFromStr(rawTxHash)
	if err != nil || len(rawTxHash) != chainhash.MaxHashStringSize {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest, fmt.Errorf("invalid tx hash: %q", rawTxHash), c.logger)

		return
	}

	confirmations, err := c.cached(
		r.Context(), "confirmations/"+chainConfig.ChainID+"/"+txHash.String(), bitcoinConfirmationsCacheDuration,
		func(ctx context.Context) (any, error) {
			return fetchBitcoinTxConfirmations(ctx, chainConfig, *txHash)
		})
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusInternalServerError, fmt.Errorf("get tx confirmations: %w", err), c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, confirmations, c.logger)
}

// @Summary Submit a signed bridging transaction to Bitcoin
// @Description Takes the PSBT signed by the sender's wallet, finalizes it if the wallet did not, checks that it is a deposit to the current bridging address and broadcasts it.
// @Tags Bitcoin
// @Accept json
// @Produce json
// @Param data body commonRequest.SubmitBitcoinTxRequest true "Signed transaction"
// @Success 200 {object} response.SubmitBitcoinTxResponse "OK - Returns the transaction hash. Also when the transaction is already known to the network."
// @Failure 400 {object} response.ErrorResponse "Bad Request – not a signed deposit, or refused by the network, which does not have the transaction."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} response.ErrorResponse "Internal server error – the transaction may have been broadcast. Submit the same one again."
// @Security ApiKeyAuth
// @Router /Bitcoin/SubmitTx [post]
func (c *BitcoinControllerImpl) submitTx(w http.ResponseWriter, r *http.Request) {
	requestBody, ok := utils.DecodeModel[commonRequest.SubmitBitcoinTxRequest](w, r, c.logger)
	if !ok {
		return
	}

	c.logger.Debug("submitTx request", "body", requestBody, "url", r.URL)

	chainConfig, err := c.resolveChain(requestBody.ChainID)
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusBadRequest, err, c.logger)

		return
	}

	tx, err := bitcointx.ExtractSignedTx(requestBody.Psbt)
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusBadRequest, err, c.logger)

		return
	}

	bridgingAddress, err := utils.GetAddressToBridgeTo(
		r.Context(), c.appConfig.OracleAPI.URL, c.appConfig.OracleAPI.APIKey, chainConfig.ChainID, false)
	if err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusInternalServerError,
			fmt.Errorf("failed to retrieve bridging address: %w", err), c.logger)

		return
	}

	txHash := tx.TxHash().String()

	refusal, err := submitBitcoinDeposit(r.Context(), tx, bridgingAddress.Address, chainConfig)

	switch {
	case err != nil:
		utils.WriteErrorResponse(
			w, r, http.StatusInternalServerError, fmt.Errorf("failed to submit tx: %w", err), c.logger)
	case refusal != nil:
		utils.WriteErrorResponse(w, r, http.StatusBadRequest, refusal, c.logger)
	default:
		utils.WriteResponse(w, r, http.StatusOK, response.SubmitBitcoinTxResponse{TxHash: txHash}, c.logger)
	}
}

// submitBitcoinDeposit broadcasts the tx. A refusal is certain: the network does not have the tx. After any
// other error it may have it. The sender pays twice if told of a refusal by mistake, so a tx that can not be
// sent (again) is looked up first: its outputs may be spent, or the bridging address changed, since it was sent
func submitBitcoinDeposit(
	ctx context.Context, tx *wire.MsgTx, bridgingAddr string, chainConfig *core.BitcoinChainConfig,
) (refusal error, err error) {
	txProvider := chainConfig.ChainSpecific.TxProvider

	if err := parseBitcoinDeposit(tx, bridgingAddr, chainConfig); err != nil {
		refusal = fmt.Errorf("not a bridging tx: %w", err)
	} else {
		_, err := txProvider.Broadcast(ctx, tx)

		var statusErr *provider.HTTPStatusError

		switch {
		case err == nil, errors.Is(err, provider.ErrAlreadyKnown), errors.Is(err, provider.ErrAlreadyInChain):
			return nil, nil
		case errors.Is(err, provider.ErrMissingInputs):
			refusal = fmt.Errorf("funds are already spent: %w", err)
		case errors.As(err, &statusErr) && statusErr.StatusCode == http.StatusBadRequest:
			refusal = fmt.Errorf("refused by the bitcoin network: %w", err)
		default:
			return nil, err
		}
	}

	status, err := txProvider.GetTxStatus(ctx, tx.TxHash())
	if err != nil {
		return nil, fmt.Errorf("%w, and its status is unknown: %w", refusal, err)
	}

	if status.State != provider.TxStateNotFound {
		return nil, nil
	}

	return refusal, nil
}

func (c *BitcoinControllerImpl) resolveChain(rawChainID string) (*core.BitcoinChainConfig, error) {
	chainID := strings.TrimSpace(rawChainID)
	if chainID == "" {
		return nil, errors.New("chainId is missing")
	}

	chainConfig := c.appConfig.GetBitcoinChainConfig(chainID)
	if chainConfig == nil {
		return nil, fmt.Errorf("chain is not configured or disabled: %s", chainID)
	}

	return chainConfig, nil
}

// cached returns the cached value of the key, or fetches it once for all the requests waiting on it
func (c *BitcoinControllerImpl) cached(
	ctx context.Context, key string, duration time.Duration, fetch func(ctx context.Context) (any, error),
) (any, error) {
	if c.cache != nil {
		if value, found := c.cache.Get(key); found {
			return value, nil
		}
	}

	value, err, _ := c.flight.Do(key, func() (any, error) {
		// shared by every request waiting on this key, so one client going away must not cancel it
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), bitcoinRequestTimeout)
		defer cancel()

		value, err := fetch(ctx)
		if err != nil {
			return nil, err
		}

		if c.cache != nil {
			c.cache.SetWithTTL(key, value, 1, duration)
		}

		return value, nil
	})

	return value, err
}

func fetchBitcoinTxConfirmations(
	ctx context.Context, chainConfig *core.BitcoinChainConfig, txHash chainhash.Hash,
) (*response.BitcoinTxConfirmationsResponse, error) {
	txProvider := chainConfig.ChainSpecific.TxProvider

	status, err := txProvider.GetTxStatus(ctx, txHash)
	if err != nil {
		return nil, fmt.Errorf("failed to get tx status: %w", err)
	}

	if status.State != provider.TxStateConfirmed {
		return &response.BitcoinTxConfirmationsResponse{}, nil
	}

	tip, err := txProvider.GetTip(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get tip: %w", err)
	}

	// the servers behind the API can be a block apart, so the tip can be below the block of the tx
	return &response.BitcoinTxConfirmationsResponse{
		Confirmations: uint64(max(tip.Height-status.BlockHeight+1, 1)),
	}, nil
}

func fetchBitcoinBalance(
	ctx context.Context, chainConfig *core.BitcoinChainConfig, address string,
) (*response.BitcoinAddressBalanceResponse, error) {
	utxos, err := chainConfig.ChainSpecific.TxProvider.GetUtxos(ctx, address)
	if err != nil {
		return nil, fmt.Errorf("failed to get utxos: %w", err)
	}

	var confirmed, pending int64

	for _, utxo := range utxos {
		if utxo.Confirmed {
			confirmed += utxo.Value
		} else {
			pending += utxo.Value
		}
	}

	return &response.BitcoinAddressBalanceResponse{
		Chain:         chainConfig.ChainID,
		Address:       address,
		Amount:        fmt.Sprintf("%d", confirmed),
		PendingAmount: fmt.Sprintf("%d", pending),
	}, nil
}
