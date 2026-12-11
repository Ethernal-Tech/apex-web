package utils

import (
	"math/big"
	"testing"

	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/stretchr/testify/require"
)

func newSettings(minCol map[string]int64) core.SkylineBridgingSettings {
	m := make(map[string]*big.Int, len(minCol))
	for k, v := range minCol {
		m[k] = big.NewInt(v)
	}

	return core.SkylineBridgingSettings{MinColCoinsAllowedToBridge: m}
}

func TestTokenRepresentationForChainID(t *testing.T) {
	tests := []struct {
		chainID string
		rep     tokenRepresentation
	}{
		{common.ChainIDStrPrime, tokenRepDfm},
		{common.ChainIDStrVector, tokenRepDfm},
		{common.ChainIDStrTempo, tokenRepDfm},
		{common.ChainIDStrSolana, tokenRepLamports},
		{common.ChainIDStrNexus, tokenRepWei},
		{common.ChainIDStrUnichain, tokenRepWei},
	}

	for _, tt := range tests {
		rep, err := tokenRepresentationForChainID(tt.chainID)
		require.NoError(t, err, tt.chainID)
		require.Equal(t, tt.rep, rep, tt.chainID)
	}

	_, err := tokenRepresentationForChainID("unknown")
	require.Error(t, err)
}

func TestGetMinColoredCoinsAllowedToBridge(t *testing.T) {
	settings := newSettings(map[string]int64{
		common.ChainIDStrPrime:  1_000_000,
		common.ChainIDStrSolana: 3_000_000_000,
		common.ChainIDStrTempo:  2_500_000,
		common.ChainIDStrNexus:  4_000_000_000_000_000_000,
	})

	tests := []struct {
		name     string
		src, dst string
		expected string
	}{
		{"cardano to tempo, tempo min is dfm", common.ChainIDStrPrime, common.ChainIDStrTempo, "2500000"},
		{"cardano to nexus, nexus min is wei", common.ChainIDStrPrime, common.ChainIDStrNexus, "4000000"},
		{"solana to tempo, tempo converted to lamports", common.ChainIDStrSolana,
			common.ChainIDStrTempo, "3000000000"},
		{"cardano to solana", common.ChainIDStrPrime, common.ChainIDStrSolana, "3000000"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := GetMinColoredCoinsAllowedToBridge(tt.src, tt.dst, settings)
			require.NoError(t, err)
			require.Equal(t, tt.expected, res.String())
		})
	}

	// EVM chains, tempo included, are not supported as a source of colored coins
	for _, src := range []string{common.ChainIDStrTempo, common.ChainIDStrNexus} {
		_, err := GetMinColoredCoinsAllowedToBridge(src, common.ChainIDStrPrime, settings)
		require.Error(t, err, src)
	}

	// missing min for the destination chain
	_, err := GetMinColoredCoinsAllowedToBridge(common.ChainIDStrPrime, common.ChainIDStrScroll, settings)
	require.Error(t, err)
}
