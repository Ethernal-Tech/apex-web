package common

import (
	"math/big"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestChainDecimals(t *testing.T) {
	tests := []struct {
		chainID  string
		decimals uint8
	}{
		{ChainIDStrPrime, 6},
		{ChainIDStrVector, 6},
		{ChainIDStrCardano, 6},
		{ChainIDStrSolana, 9},
		{ChainIDStrTempo, 6},
		{ChainIDStrNexus, 18},
		{ChainIDStrPolygon, 18},
		{ChainIDStrEthereum, 18},
		{ChainIDStrKatana, 18},
		{ChainIDStrSei, 18},
		{ChainIDStrArbitrum, 18},
		{ChainIDStrScroll, 18},
		{ChainIDStrUnichain, 18},
	}

	for _, tt := range tests {
		require.Equal(t, tt.decimals, ChainDecimals(tt.chainID), tt.chainID)
	}
}

func TestIsEvmChainID_Tempo(t *testing.T) {
	require.True(t, IsEvmChainID(ChainIDStrTempo))
	require.False(t, IsCardanoChainID(ChainIDStrTempo))
	require.False(t, IsSolanaChainID(ChainIDStrTempo))
}

func TestChainAmountToDfmCeil(t *testing.T) {
	tests := []struct {
		name     string
		amount   string
		decimals uint8
		expected string
	}{
		{"wei exact", "1000000000000", 18, "1"},
		{"wei remainder", "1000000000001", 18, "2"},
		{"wei below one dfm", "5", 18, "1"},
		{"wei zero", "0", 18, "0"},
		{"dfm", "1500000", 6, "1500000"},
		{"lamports remainder", "1001", 9, "2"},
		{"lamports exact", "2000", 9, "2"},
		{"fewer than dfm decimals", "7", 4, "700"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			amount, ok := new(big.Int).SetString(tt.amount, 10)
			require.True(t, ok)

			require.Equal(t, tt.expected, ChainAmountToDfmCeil(amount, tt.decimals).String())
			require.Equal(t, tt.amount, amount.String(), "input must not be mutated")
		})
	}

	wei, _ := new(big.Int).SetString("123456789012345678", 10)
	require.Equal(t, WeiToDfmCeil(wei), ChainAmountToDfmCeil(wei, WeiDecimals))
}
