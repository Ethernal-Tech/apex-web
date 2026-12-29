package cardanotx

import (
	"encoding/json"
	"errors"
	"fmt"

	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
)

type CardanoChainConfig struct {
	NetworkID            cardanowallet.CardanoNetworkType `json:"-"`
	NetworkMagic         uint32                           `json:"-"`
	OgmiosURL            string                           `json:"ogmiosUrl,omitempty"`
	KupoURL              string                           `json:"kupoUrl,omitempty"`
	KupoReqPerSecond     uint                             `json:"kupoReqPerSecond,omitempty"`
	BlockfrostURL        string                           `json:"blockfrostUrl,omitempty"`
	BlockfrostAPIKey     string                           `json:"blockfrostApiKey,omitempty"`
	UseDemeter           bool                             `json:"useDemeter,omitempty"`
	SocketPath           string                           `json:"socketPath,omitempty"`
	PotentialFee         uint64                           `json:"potentialFee"`
	TTLSlotNumberInc     uint64                           `json:"ttlSlotNumberIncrement"`
	CardanoCliBinaryName string                           `json:"cardanoCliBinaryName,omitempty"`
}

func NewCardanoChainConfig(rawMessage json.RawMessage) (*CardanoChainConfig, error) {
	var cardanoChainConfig CardanoChainConfig
	if err := json.Unmarshal(rawMessage, &cardanoChainConfig); err != nil {
		return nil, fmt.Errorf("failed to unmarshal Cardano configuration: %w", err)
	}

	return &cardanoChainConfig, nil
}

func (config CardanoChainConfig) Serialize() ([]byte, error) {
	return json.Marshal(config)
}

// CreateTxProvider creates the tx provider for the chain. If KupoURL is set, UTXOs are retrieved from Kupo
func (config CardanoChainConfig) CreateTxProvider() (cardanowallet.ITxProvider, error) {
	provider, err := config.createBaseTxProvider()
	if err != nil {
		return nil, err
	}

	if config.KupoURL != "" {
		return newTxProviderKupo(provider, config.KupoURL, config.KupoReqPerSecond), nil
	}

	return provider, nil
}

func (config CardanoChainConfig) createBaseTxProvider() (cardanowallet.ITxProvider, error) {
	if config.OgmiosURL != "" {
		return cardanowallet.NewTxProviderOgmios(config.OgmiosURL), nil
	}

	if config.SocketPath != "" {
		return cardanowallet.NewTxProviderCli(
			uint(config.NetworkMagic), config.SocketPath, cardanowallet.ResolveCardanoCliBinary(config.CardanoCliBinaryName))
	}

	if config.BlockfrostURL != "" {
		if config.UseDemeter {
			return cardanowallet.NewTxProviderDemeter(config.BlockfrostURL, config.BlockfrostAPIKey, "", ""), nil
		}

		return cardanowallet.NewTxProviderBlockFrost(config.BlockfrostURL, config.BlockfrostAPIKey), nil
	}

	return nil, errors.New("neither a blockfrost nor a ogmios nor a socket path is specified")
}
