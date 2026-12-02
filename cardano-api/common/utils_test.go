package common

import (
	"testing"

	solanawallet "github.com/Ethernal-Tech/solana-infrastructure/wallet"
	"github.com/gagliardetto/solana-go"
	"github.com/stretchr/testify/require"
)

// the relayer refuses off-curve receivers, so the bridging requests built here must reject them too
func TestIsValidSolanaReceiverAddress(t *testing.T) {
	pda, _, err := solana.FindProgramAddress([][]byte{[]byte("vault")}, solana.SystemProgramID)
	require.NoError(t, err)
	require.False(t, pda.IsOnCurve())

	// a PDA is a valid Solana address, it just cannot receive a bridged payout
	require.NoError(t, solanawallet.ValidateAddress(pda.String(), true))

	require.True(t, IsValidSolanaReceiverAddress(solana.NewWallet().PublicKey().String()))
	require.False(t, IsValidSolanaReceiverAddress(pda.String()))
	require.False(t, IsValidSolanaReceiverAddress("invalid_address"))
	require.False(t, IsValidSolanaReceiverAddress(""))
}
