package cardanotx

import (
	"testing"

	"github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	"github.com/stretchr/testify/require"
)

func TestIsValidReceiverAddress(t *testing.T) {
	const (
		script = "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv"
		byron  = "37btjrVyb4KDXBNC4haBVPCrro8AQPHwvCMp3RFhhSVWwfFmZ6wwzSK6JK1hY6wHNmtrpTf1kdbva8TCneM2YsiXT7mrzT21EacHnPpz5YyUdj64na"
	)

	require.True(t, IsValidReceiverAddress(script, wallet.TestNetNetwork))
	require.False(t, IsValidReceiverAddress(script, wallet.MainNetNetwork))
	require.False(t, IsValidReceiverAddress("addr_test1", wallet.TestNetNetwork))

	// accepted for the outputs of other transactions, but not by the oracle
	require.True(t, IsValidOutputAddress(byron, wallet.TestNetNetwork))
	require.False(t, IsValidReceiverAddress(byron, wallet.TestNetNetwork))
}
