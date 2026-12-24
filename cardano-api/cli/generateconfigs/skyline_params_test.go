package cligenerateconfigs

import (
	"testing"

	"github.com/stretchr/testify/require"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	"github.com/Ethernal-Tech/cardano-api/common"
)

func TestBitcoinFlags(t *testing.T) {
	valid := skylineGenerateConfigsParams{
		bitcoinIsEnabled: true, bitcoinNetwork: "testnet4", bitcoinAPIURL: "https://mempool.space/testnet4/api",
		chainIDsConfig: "chain_ids.json",
	}
	require.NoError(t, valid.validateBitcoinFlags())

	chain := valid.bitcoinChains()[common.ChainIDStrBitcoin]
	require.True(t, chain.IsEnabled)
	require.Equal(t, btccommon.NetworkTestnet4, chain.ChainSpecific.Network)
	require.Equal(t, valid.bitcoinAPIURL, chain.ChainSpecific.APIURL)

	for flag, change := range map[string]func(*skylineGenerateConfigsParams){
		bitcoinNetworkFlag: func(p *skylineGenerateConfigsParams) { p.bitcoinNetwork = "testnet3" },
		bitcoinAPIURLFlag:  func(p *skylineGenerateConfigsParams) { p.bitcoinAPIURL = "mempool.space" },
		chainIDsConfigFlag: func(p *skylineGenerateConfigsParams) { p.chainIDsConfig = "" },
	} {
		p := valid
		change(&p)
		require.ErrorContains(t, p.validateBitcoinFlags(), flag)
	}

	// without the flag there is no chain in the config, whatever the other flags are
	disabled := skylineGenerateConfigsParams{bitcoinNetwork: "testnet3"}
	require.NoError(t, disabled.validateBitcoinFlags())
	require.Empty(t, disabled.bitcoinChains())
}
