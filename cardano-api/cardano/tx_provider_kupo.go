package cardanotx

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"

	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	"golang.org/x/time/rate"
)

// defaultKupoRequestsPerSecond is used if kupoReqPerSecond is not configured.
// It matches the limit of the hosted (Demeter) kupo
const defaultKupoRequestsPerSecond = 5

// kupoLimiters holds one limiter per kupo url. It is shared by the whole process,
// because a new tx provider is created for almost every api request
var kupoLimiters sync.Map

// txProviderKupo retrieves UTXOs from Kupo, which indexes them by address.
// Everything else (tip, protocol parameters, submit...) is delegated to the wrapped provider.
type txProviderKupo struct {
	cardanowallet.ITxProvider
	url     string
	limiter *rate.Limiter
}

var _ cardanowallet.ITxProvider = (*txProviderKupo)(nil)

type kupoMatch struct {
	TransactionID string `json:"transaction_id"`
	OutputIndex   uint32 `json:"output_index"`
	Value         struct {
		Coins  uint64            `json:"coins"`
		Assets map[string]uint64 `json:"assets"`
	} `json:"value"`
}

func newTxProviderKupo(
	base cardanowallet.ITxProvider, url string, requestsPerSecond uint,
) *txProviderKupo {
	return &txProviderKupo{
		ITxProvider: base,
		url:         url,
		limiter:     getKupoLimiter(url, requestsPerSecond),
	}
}

func getKupoLimiter(url string, requestsPerSecond uint) *rate.Limiter {
	if requestsPerSecond == 0 {
		requestsPerSecond = defaultKupoRequestsPerSecond
	}

	// burst of 1 spaces the requests evenly, so the limit is not exceeded in any one second window
	limiter, _ := kupoLimiters.LoadOrStore(url, rate.NewLimiter(rate.Limit(requestsPerSecond), 1))

	return limiter.(*rate.Limiter) //nolint:forcetypeassert
}

// GetUtxos implements cardanowallet.ITxProvider.
func (k *txProviderKupo) GetUtxos(ctx context.Context, addr string) ([]cardanowallet.Utxo, error) {
	requestURL, err := url.JoinPath(k.url, "matches", addr)
	if err != nil {
		return nil, fmt.Errorf("invalid kupo url: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL+"?unspent", nil)
	if err != nil {
		return nil, err
	}

	if err := k.limiter.Wait(ctx); err != nil {
		return nil, fmt.Errorf("kupo rate limiter: %w", err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, getKupoError(resp)
	}

	var matches []kupoMatch
	if err := json.NewDecoder(resp.Body).Decode(&matches); err != nil {
		return nil, fmt.Errorf("failed to decode kupo response: %w", err)
	}

	utxos := make([]cardanowallet.Utxo, len(matches))

	for i, match := range matches {
		tokens, err := match.getTokens()
		if err != nil {
			return nil, err
		}

		utxos[i] = cardanowallet.Utxo{
			Hash:   match.TransactionID,
			Index:  match.OutputIndex,
			Amount: match.Value.Coins,
			Tokens: tokens,
		}
	}

	return utxos, nil
}

func (m kupoMatch) getTokens() ([]cardanowallet.TokenAmount, error) {
	if len(m.Value.Assets) == 0 {
		return nil, nil
	}

	tokens := make([]cardanowallet.TokenAmount, 0, len(m.Value.Assets))

	for assetID, amount := range m.Value.Assets {
		// asset id is {policyID}.{hex name}, or just {policyID} if the asset name is empty
		policyID, hexName, _ := strings.Cut(assetID, ".")

		name, err := hex.DecodeString(hexName)
		if err != nil {
			return nil, fmt.Errorf("invalid asset id %s in kupo response: %w", assetID, err)
		}

		tokens = append(tokens, cardanowallet.TokenAmount{
			Token:  cardanowallet.NewToken(policyID, string(name)),
			Amount: amount,
		})
	}

	return tokens, nil
}

// getKupoError keeps the "status code N" wording, because infrastructure's IsRetryableError relies on it
func getKupoError(resp *http.Response) error {
	var body struct {
		Hint string `json:"hint"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || body.Hint == "" {
		return fmt.Errorf("kupo status code %d", resp.StatusCode)
	}

	return fmt.Errorf("kupo status code %d: %s", resp.StatusCode, body.Hint)
}
