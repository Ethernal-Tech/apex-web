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
	cache "github.com/dgraph-io/ristretto"
	"github.com/hashicorp/go-hclog"
	"golang.org/x/sync/singleflight"
)

const (
	// same purpose as the Solana ones: the load on the public API does not depend on the number of users
	bitcoinBalanceCacheDuration = 10 * time.Second
	bitcoinBalanceTimeout       = 20 * time.Second
)

// BitcoinControllerImpl gives the frontends what they need from a Bitcoin chain, through the chain's
// rate-limited tx provider
type BitcoinControllerImpl struct {
	appConfig     *core.AppConfig
	balanceCache  *cache.Cache
	balanceFlight singleflight.Group
	logger        hclog.Logger
}

var _ core.APIController = (*BitcoinControllerImpl)(nil)

func NewBitcoinController(appConfig *core.AppConfig, logger hclog.Logger) *BitcoinControllerImpl {
	balanceCache, err := cache.NewCache(&cache.Config{
		NumCounters: 100_000, // recommended: 10x the number of items you expect to store
		MaxCost:     10_000,  // every entry costs 1, so at most 10k addresses
		BufferItems: 64,
	})
	if err != nil {
		logger.Warn("can't initialise a new cache", "err", err)
	}

	return &BitcoinControllerImpl{
		appConfig:    appConfig,
		balanceCache: balanceCache,
		logger:       logger,
	}
}

func (*BitcoinControllerImpl) GetPathPrefix() string {
	return "Bitcoin"
}

func (c *BitcoinControllerImpl) GetEndpoints() []*core.APIEndpoint {
	return []*core.APIEndpoint{
		{Path: getBalancePath, Method: http.MethodGet, Handler: c.getBalance},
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

	cacheKey := chainConfig.ChainID + "/" + address

	if c.balanceCache != nil {
		if cached, found := c.balanceCache.Get(cacheKey); found {
			utils.WriteResponse(w, r, http.StatusOK, cached, c.logger)

			return
		}
	}

	balance, err, _ := c.balanceFlight.Do(cacheKey, func() (any, error) {
		// shared by every request waiting on this key, so one client going away must not cancel it
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), bitcoinBalanceTimeout)
		defer cancel()

		balance, err := fetchBitcoinBalance(ctx, chainConfig, address)
		if err != nil {
			return nil, err
		}

		if c.balanceCache != nil {
			c.balanceCache.SetWithTTL(cacheKey, balance, 1, bitcoinBalanceCacheDuration)
		}

		return balance, nil
	})
	if err != nil {
		utils.WriteErrorResponse(w, r, http.StatusInternalServerError, fmt.Errorf("get balance: %w", err), c.logger)

		return
	}

	utils.WriteResponse(w, r, http.StatusOK, balance, c.logger)
}

// @Summary Submit a signed bridging transaction to Bitcoin
// @Description Takes the PSBT signed by the sender's wallet, finalizes it if the wallet did not, checks that it is a deposit to the current bridging address and broadcasts it.
// @Tags Bitcoin
// @Accept json
// @Produce json
// @Param data body commonRequest.SubmitBitcoinTxRequest true "Signed transaction"
// @Success 200 {object} response.SubmitBitcoinTxResponse "OK - Returns the transaction hash. Also when the transaction is already known to the network."
// @Failure 400 {object} response.ErrorResponse "Bad Request – not a signed deposit, or its inputs are already spent."
// @Failure 401 {object} response.ErrorResponse "Unauthorized – API key missing or invalid."
// @Failure 500 {object} response.ErrorResponse "Internal server error – the broadcast failed."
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

	if err := parseBitcoinDeposit(tx, bridgingAddress.Address, chainConfig); err != nil {
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest, fmt.Errorf("not a bridging tx: %w", err), c.logger)

		return
	}

	hash, err := chainConfig.ChainSpecific.TxProvider.Broadcast(r.Context(), tx)

	switch {
	case err == nil, errors.Is(err, provider.ErrAlreadyKnown), errors.Is(err, provider.ErrAlreadyInChain):
		utils.WriteResponse(
			w, r, http.StatusOK, response.SubmitBitcoinTxResponse{TxHash: hash.String()}, c.logger)
	case errors.Is(err, provider.ErrMissingInputs):
		utils.WriteErrorResponse(
			w, r, http.StatusBadRequest, fmt.Errorf("funds are already spent: %w", err), c.logger)
	default:
		utils.WriteErrorResponse(
			w, r, http.StatusInternalServerError, fmt.Errorf("failed to submit tx: %w", err), c.logger)
	}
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
