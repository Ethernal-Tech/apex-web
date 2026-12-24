package common

import (
	"math/big"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestChainIDConverter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "chainIDs.json")
	require.NoError(t, os.WriteFile(path, []byte(
		`{"chainIDs": [{"chainID": "prime", "chainIDNum": 1}, {"chainID": "bitcoin", "chainIDNum": 13}]}`), 0o600))

	converter, err := LoadChainIDConverter(path)
	require.NoError(t, err)

	num, err := converter.ToChainIDNum("bitcoin")
	require.NoError(t, err)
	require.Equal(t, uint8(13), num)

	str, err := converter.ToChainIDStr(1)
	require.NoError(t, err)
	require.Equal(t, "prime", str)

	_, err = converter.ToChainIDNum("vector")
	require.ErrorContains(t, err, "unknown chain ID")

	_, err = converter.ToChainIDStr(2)
	require.ErrorContains(t, err, "unknown chain ID")
}

func TestBitcoinAmountConversions(t *testing.T) {
	big := big.NewInt

	require.Equal(t, big(12_340_000_000_000), SatsToWei(big(1234)))
	require.Equal(t, big(123_400), DfmToSats(big(1234)))
	require.Equal(t, big(12_340), SatsToLamports(big(1234)))

	// minimums never get lower by a conversion
	require.Equal(t, big(1), WeiToSatsCeil(big(10_000_000_000)))
	require.Equal(t, big(2), WeiToSatsCeil(big(10_000_000_001)))
	require.Equal(t, big(13), SatsToDfmCeil(big(1201)))
	require.Equal(t, big(12), SatsToDfmCeil(big(1200)))
	require.Equal(t, big(2), LamportsToSatsCeil(big(11)))
	require.Zero(t, LamportsToSatsCeil(big(0)).Sign())
}
