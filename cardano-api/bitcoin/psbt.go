package bitcointx

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/wire/v2"
)

// ExtractSignedTx returns the transaction of a signed PSBT, in base64 or hex. Wallets differ in whether
// they finalize the inputs they sign, so the inputs that are not final are finalized here
func ExtractSignedTx(signedPsbt string) (*wire.MsgTx, error) {
	raw, err := hex.DecodeString(signedPsbt)
	if err != nil {
		raw, err = base64.StdEncoding.DecodeString(signedPsbt)
		if err != nil {
			return nil, errors.New("psbt is neither base64 nor hex")
		}
	}

	packet, err := psbt.NewFromRawBytes(bytes.NewReader(raw), false)
	if err != nil {
		return nil, fmt.Errorf("invalid psbt: %w", err)
	}

	if err := psbt.MaybeFinalizeAll(packet); err != nil {
		return nil, fmt.Errorf("psbt is not signed: %w", err)
	}

	tx, err := psbt.Extract(packet)
	if err != nil {
		return nil, fmt.Errorf("failed to extract tx from psbt: %w", err)
	}

	return tx, nil
}
