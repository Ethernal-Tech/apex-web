package core

import (
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/hashicorp/go-hclog"
	"github.com/stretchr/testify/require"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/common"
)

const testBitcoinTokenID uint16 = 20

func bitcoinAppConfig(t *testing.T) *AppConfig {
	t.Helper()

	raw, err := json.Marshal(common.ChainIDsConfigFile{ChainIDConfig: []common.ChainIDConfig{
		{ChainID: common.ChainIDStrBitcoin, ChainIDNum: 13},
	}})
	require.NoError(t, err)

	path := filepath.Join(t.TempDir(), "chain_ids.json")
	require.NoError(t, os.WriteFile(path, raw, 0o600))

	return &AppConfig{
		RunMode:            common.SkylineMode,
		ChainIDsConfigPath: path,
		BitcoinChains: map[string]*BitcoinChainConfig{
			common.ChainIDStrBitcoin: {
				IsEnabled: true,
				ChainSpecific: &bitcointx.BitcoinChainConfig{
					Network: btccommon.NetworkTestnet4, APIURL: "http://127.0.0.1:1/api",
				},
			},
		},
	}
}

func TestFillOut_BitcoinConfigErrors(t *testing.T) {
	for name, test := range map[string]struct {
		change func(*AppConfig)
		err    string
	}{
		"reactor": {
			func(cfg *AppConfig) { cfg.RunMode = common.ReactorMode }, "bitcoin chains are supported only in",
		},
		"no chain ids": {
			func(cfg *AppConfig) { cfg.ChainIDsConfigPath = "" }, "chainIDsConfigPath is required",
		},
		"chain ids file missing": {
			func(cfg *AppConfig) { cfg.ChainIDsConfigPath += ".none" }, "failed to load chain IDs config",
		},
		"no chain specific": {
			func(cfg *AppConfig) { cfg.BitcoinChains[common.ChainIDStrBitcoin].ChainSpecific = nil },
			"missing chain specific config",
		},
		"unknown network": {
			func(cfg *AppConfig) { cfg.BitcoinChains[common.ChainIDStrBitcoin].ChainSpecific.Network = "testnet3" },
			"invalid config for chain",
		},
		"indexer without the chain": {
			func(cfg *AppConfig) {
				cfg.Indexer = &IndexerConfig{
					DbsPath: t.TempDir(), BitcoinChains: map[string]*BitcoinIndexerConfig{"other": {}},
				}
			},
			"bitcoin chain other is not defined",
		},
	} {
		t.Run(name, func(t *testing.T) {
			appConfig := bitcoinAppConfig(t)
			test.change(appConfig)

			require.ErrorContains(t, appConfig.FillOut(t.Context(), hclog.NewNullLogger()), test.err)
		})
	}
}

// The oracle sends the minimum bridging fee of Bitcoin in wei and its other amounts in satoshis.
func TestFillOut_BitcoinSettings(t *testing.T) {
	settings := SkylineSettingsResponse{
		MinChainFeeForBridging:              map[string]string{common.ChainIDStrBitcoin: "10000000000001"},
		MinOperationFee:                     map[string]string{common.ChainIDStrBitcoin: "300"},
		MinColCoinsAllowedToBridge:          map[string]string{common.ChainIDStrBitcoin: "1500"},
		MaxAmountAllowedToBridge:            "0",
		MaxTokenAmountAllowedToBridge:       "0",
		BitcoinConfirmationBlockCount:       map[string]uint64{common.ChainIDStrBitcoin: 6},
		BitcoinMaxAmountAllowedToBridgeSats: map[string]uint64{common.ChainIDStrBitcoin: 150_000},
		EcosystemTokens:                     []EcosystemToken{{ID: testBitcoinTokenID, Name: "BTC"}},
		DirectionConfig: map[string]DirectionConfig{common.ChainIDStrBitcoin: {
			Tokens: map[uint16]Token{testBitcoinTokenID: {ChainSpecific: bitcointx.CurrencyTokenName}},
		}},
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(settings)
	}))
	t.Cleanup(server.Close)

	appConfig := bitcoinAppConfig(t)
	appConfig.OracleAPI.URL = server.URL

	require.NoError(t, appConfig.FillOut(t.Context(), hclog.NewNullLogger()))

	got := appConfig.SkylineBridgingSettings
	// 1000 satoshis and one wei: rounded up, a lower fee would be refused by the oracle
	require.Equal(t, big.NewInt(1001), got.MinChainFeeForBridging[common.ChainIDStrBitcoin])
	require.Equal(t, big.NewInt(300), got.MinOperationFee[common.ChainIDStrBitcoin])
	require.Equal(t, big.NewInt(1500), got.MinColCoinsAllowedToBridge[common.ChainIDStrBitcoin])
	require.Equal(t, uint64(150_000), got.BitcoinMaxAmountAllowedToBridgeSats[common.ChainIDStrBitcoin])

	chainIDNum, err := appConfig.ChainIDs.ToChainIDNum(common.ChainIDStrBitcoin)
	require.NoError(t, err)
	require.Equal(t, uint8(13), chainIDNum)
	require.NotNil(t, appConfig.GetBitcoinChainConfig(common.ChainIDStrBitcoin).ChainSpecific.TxProvider)

	// the currency of a Bitcoin chain has its own name
	settings.DirectionConfig[common.ChainIDStrBitcoin].Tokens[testBitcoinTokenID] = Token{ChainSpecific: "lovelace"}

	appConfig = bitcoinAppConfig(t)
	appConfig.OracleAPI.URL = server.URL

	require.Error(t, appConfig.FillOut(t.Context(), hclog.NewNullLogger()))
}
