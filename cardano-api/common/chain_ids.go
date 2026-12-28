package common

import (
	"fmt"
)

type ChainIDsConfigFile struct {
	ChainIDConfig []ChainIDConfig `json:"chainIDs"`
}

type ChainIDConfig struct {
	ChainID    string `json:"chainID"`
	ChainIDNum uint8  `json:"chainIDNum"`
	ChainType  string `json:"chainType,omitempty"`
}

// ChainIDConverter maps numeric chain IDs, as used by the bridge contracts, EVM gateways and Bitcoin deposit
// notes, to chain ID strings
type ChainIDConverter map[uint8]string

func LoadChainIDConverter(path string) (ChainIDConverter, error) {
	file, err := LoadJSON[ChainIDsConfigFile](path)
	if err != nil {
		return nil, fmt.Errorf("failed to load chain IDs config %s: %w", path, err)
	}

	converter := make(ChainIDConverter, len(file.ChainIDConfig))
	for _, cfg := range file.ChainIDConfig {
		converter[cfg.ChainIDNum] = cfg.ChainID
	}

	return converter, nil
}

func (c ChainIDConverter) ToChainIDStr(chainIDNum uint8) (string, error) {
	chainID, exists := c[chainIDNum]
	if !exists {
		return "", fmt.Errorf("unknown chain ID number: %d", chainIDNum)
	}

	return chainID, nil
}

func (c ChainIDConverter) ToChainIDNum(chainID string) (uint8, error) {
	for num, str := range c {
		if str == chainID {
			return num, nil
		}
	}

	return 0, fmt.Errorf("unknown chain ID: %s", chainID)
}
