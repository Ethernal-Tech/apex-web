package bitcointx

import (
	"fmt"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/provider"
	"github.com/hashicorp/go-hclog"
)

// CurrencyTokenName is the chainSpecific value of BTC in the direction config (same as in apex-bridge)
const CurrencyTokenName = "btc"

type BitcoinChainConfig struct {
	// Network is mainnet, testnet4, signet or regtest
	Network btccommon.Network `json:"network"`
	// APIURL is the root of an Esplora-style REST API, e.g. https://mempool.space/testnet4/api
	APIURL string `json:"apiUrl"`
	// APIRequestsPerSecond limits the requests to the API (default 5)
	APIRequestsPerSecond int `json:"apiRequestsPerSecond,omitempty"`
	// TxProvider is shared by all users of the chain, so that the request limit holds for all of them
	TxProvider provider.ITxProvider `json:"-"`
}

// Init checks the config and creates the tx provider
func (config *BitcoinChainConfig) Init(logger hclog.Logger) error {
	network, err := btccommon.ParseNetwork(string(config.Network))
	if err != nil {
		return err
	}

	txProvider, err := provider.NewEsploraClient(provider.EsploraConfig{
		BaseURL: config.APIURL,
		RPS:     config.APIRequestsPerSecond,
		Logger:  logger,
	})
	if err != nil {
		return fmt.Errorf("failed to create tx provider: %w", err)
	}

	config.Network = network
	config.TxProvider = txProvider

	return nil
}
