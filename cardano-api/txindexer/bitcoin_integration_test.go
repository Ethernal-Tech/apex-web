//go:build integration

package txindexer_test

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/provider"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/testutil/regtest"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	"github.com/Ethernal-Tech/cardano-api/api/controllers"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/Ethernal-Tech/cardano-api/txindexer"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/hashicorp/go-hclog"
	"github.com/stretchr/testify/require"
)

const (
	integrationReceiver  = "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9"
	integrationCurrency  = uint16(20)
	integrationWaitFor   = 30 * time.Second
	integrationPollEvery = 200 * time.Millisecond
)

// TestIntegrationBitcoinDeposit creates a deposit over the API for every kind of sender address, has the wallet
// of a regtest node sign it, submits it over the API and finds it with the indexer, which parses it with the
// oracle's parser. The test needs bitcoind, see testutil/regtest of bitcoin-infrastructure:
//
//	BITCOIND_BINARY=<path> go test -tags integration -run Integration ./txindexer/
func TestIntegrationBitcoinDeposit(t *testing.T) {
	node := regtest.Start(t)

	txProvider, err := provider.NewBitcoindClient(provider.BitcoindConfig{
		Network: btccommon.NetworkRegtest, URL: node.RPCURL, User: node.RPCUser, Password: node.RPCPassword,
	})
	require.NoError(t, err)

	keys := make([]btcwallet.XOnlyPubKey, 4)

	for i := range keys {
		key, err := btcwallet.GenerateKey()
		require.NoError(t, err)

		keys[i] = key.PublicKey()
	}

	bridgeScript, err := btcwallet.NewBridgeMultiATaprootScript(keys)
	require.NoError(t, err)

	bridgeAddr, err := bridgeScript.Address(btccommon.NetworkRegtest)
	require.NoError(t, err)

	oracle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprintf(w, `{"address": "%s", "addresses": ["%s"]}`, bridgeAddr, bridgeAddr)
	}))
	t.Cleanup(oracle.Close)

	appConfig := integrationAppConfig(t, oracle.URL, txProvider)
	call := integrationAPI(t, appConfig)

	manager, err := txindexer.NewManager(appConfig, hclog.NewNullLogger())
	require.NoError(t, err)

	ctx, cancel := context.WithCancel(context.Background())
	manager.Start(ctx)

	t.Cleanup(func() {
		cancel()
		require.NoError(t, manager.Close())
	})

	for i, addrType := range []string{"bech32", "bech32m", "p2sh-segwit"} {
		var (
			addr string
			info struct {
				PubKey   string `json:"pubkey"`
				Embedded struct {
					PubKey string `json:"pubkey"`
				} `json:"embedded"`
				Desc string `json:"desc"`
			}
		)

		node.WalletCall(t, "getnewaddress", &addr, "", addrType)
		node.WalletCall(t, "getaddressinfo", &info, addr)
		node.Fund(t, addr, 100_000)
		node.Fund(t, addr, 90_000)

		publicKey := info.PubKey
		if addrType == "p2sh-segwit" {
			publicKey = info.Embedded.PubKey
		}

		var created struct {
			BridgingTx struct {
				BtcTx struct {
					Psbt       string `json:"psbt"`
					InputCount int    `json:"inputCount"`
				} `json:"btcTx"`
			} `json:"bridgingTx"`
		}

		call("CreateBitcoinBridgingTx", map[string]any{
			"senderAddr": addr, "senderPublicKey": publicKey,
			"sourceChainId": common.ChainIDStrBitcoin, "destinationChainId": common.ChainIDStrNexus,
			"transactions": []map[string]any{{"addr": integrationReceiver, "amount": 150_000}},
		}, &created)
		require.Equal(t, 2, created.BridgingTx.BtcTx.InputCount, addrType)

		// the wallet signs and leaves the inputs unfinalized, the API finalizes them
		var processed struct {
			Psbt string `json:"psbt"`
		}

		node.WalletCall(t, "walletprocesspsbt", &processed, created.BridgingTx.BtcTx.Psbt, true, "DEFAULT", true, false)

		var submitted struct {
			TxHash string `json:"txHash"`
		}

		submit := map[string]any{"chainId": common.ChainIDStrBitcoin, "psbt": processed.Psbt}

		call("SubmitTx", submit, &submitted)
		require.Len(t, submitted.TxHash, 64)

		first := submitted.TxHash

		// a repeated submit is not an error
		call("SubmitTx", submit, &submitted)
		require.Equal(t, first, submitted.TxHash)

		node.Mine(t, 1)

		// a node lists only confirmed outputs (scantxoutset), a REST API also those in the mempool
		require.Eventually(t, func() bool {
			page, err := manager.Store().GetBridgingTxs(uint64(i), 10)

			return err == nil && len(page.Txs) == 1
		}, integrationWaitFor, integrationPollEvery, addrType)

		page, err := manager.Store().GetBridgingTxs(uint64(i), 10)
		require.NoError(t, err)

		bridgingTx := page.Txs[0]
		require.Equal(t, submitted.TxHash, bridgingTx.TxHash)
		require.Equal(t, addr, bridgingTx.SenderAddr)
		require.Equal(t, common.ChainIDStrNexus, bridgingTx.DestinationChainID)
		require.Equal(t, []txindexer.BridgingTxReceiver{
			{Address: integrationReceiver, Amount: "150000", TokenID: integrationCurrency},
		}, bridgingTx.Receivers)
		require.Equal(t, "1000", bridgingTx.BridgingFee)
		require.Equal(t, "300", bridgingTx.OperationFee)
		require.Equal(t, "151300", bridgingTx.Value)
		require.Equal(t, uint64(node.BlockCount(t)), bridgingTx.BlockNumber)

		logRawTx(t, txProvider, addrType, submitted.TxHash)
	}
}

func integrationAppConfig(t *testing.T, oracleURL string, txProvider provider.ITxProvider) *core.AppConfig {
	t.Helper()

	return &core.AppConfig{
		RunMode: common.SkylineMode,
		EthChains: map[string]*core.EthChainConfig{
			common.ChainIDStrNexus: {ChainID: common.ChainIDStrNexus, IsEnabled: true},
		},
		BitcoinChains: map[string]*core.BitcoinChainConfig{
			common.ChainIDStrBitcoin: {
				ChainID: common.ChainIDStrBitcoin, IsEnabled: true,
				ChainSpecific: &bitcointx.BitcoinChainConfig{
					Network: btccommon.NetworkRegtest, TxProvider: feeEstimator{txProvider},
				},
			},
		},
		ChainIDs:  common.ChainIDConverter{3: common.ChainIDStrNexus, 13: common.ChainIDStrBitcoin},
		OracleAPI: core.OracleAPISettings{URL: oracleURL},
		Indexer: &core.IndexerConfig{
			DbsPath: filepath.Join(t.TempDir(), "dbs"), RetentionPeriod: time.Hour, PruneInterval: time.Hour,
			BitcoinChains: map[string]*core.BitcoinIndexerConfig{
				common.ChainIDStrBitcoin: {
					ChainID: common.ChainIDStrBitcoin, PollInterval: time.Second, MaxBlockDepth: 100,
				},
			},
		},
		SkylineBridgingSettings: core.SkylineBridgingSettings{
			MinChainFeeForBridging: map[string]*big.Int{common.ChainIDStrBitcoin: big.NewInt(1000)},
			MinOperationFee:        map[string]*big.Int{common.ChainIDStrBitcoin: big.NewInt(300)},
			MinColCoinsAllowedToBridge: map[string]*big.Int{
				common.ChainIDStrBitcoin: big.NewInt(1000), common.ChainIDStrNexus: big.NewInt(1),
			},
			MaxAmountAllowedToBridge:            "0",
			BitcoinMaxAmountAllowedToBridgeSats: map[string]uint64{common.ChainIDStrBitcoin: 1_000_000},
			DirectionConfig: map[string]core.DirectionConfig{
				common.ChainIDStrBitcoin: {
					Tokens: map[uint16]core.Token{integrationCurrency: {ChainSpecific: bitcointx.CurrencyTokenName}},
					DestinationChain: map[string]core.TokenPairs{
						common.ChainIDStrNexus: {{SourceTokenID: integrationCurrency, DestinationTokenID: 21}},
					},
				},
			},
		},
	}
}

// integrationAPI returns a function that calls an endpoint of the Bitcoin related controllers
func integrationAPI(t *testing.T, appConfig *core.AppConfig) func(path string, body, out any) {
	t.Helper()

	handlers := map[string]core.APIEndpointHandler{}

	for _, controller := range []core.APIController{
		controllers.NewSkylineTxController(appConfig, hclog.NewNullLogger()),
		controllers.NewBitcoinController(appConfig, hclog.NewNullLogger()),
	} {
		for _, endpoint := range controller.GetEndpoints() {
			handlers[endpoint.Path] = endpoint.Handler
		}
	}

	return func(path string, body, out any) {
		t.Helper()

		raw, err := json.Marshal(body)
		require.NoError(t, err)

		recorder := httptest.NewRecorder()
		handlers[path](recorder, httptest.NewRequest(http.MethodPost, "/"+path, bytes.NewReader(raw)))

		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), out))
	}
}

// feeEstimator replaces the fee estimate, which a regtest node does not have
type feeEstimator struct {
	provider.ITxProvider
}

func (feeEstimator) EstimateFeeRate(context.Context, int) (provider.FeeRate, error) {
	return 3, nil
}

func logRawTx(t *testing.T, txProvider provider.ITxProvider, addrType, txHash string) {
	t.Helper()

	hash, err := chainhash.NewHashFromStr(txHash)
	require.NoError(t, err)

	tx, err := txProvider.GetTx(context.Background(), *hash)
	require.NoError(t, err)

	var buf bytes.Buffer

	require.NoError(t, tx.Serialize(&buf))

	t.Logf("%s %s %s", addrType, txHash, hex.EncodeToString(buf.Bytes()))
}
