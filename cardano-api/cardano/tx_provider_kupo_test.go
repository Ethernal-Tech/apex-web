package cardanotx

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	infracommon "github.com/Ethernal-Tech/cardano-infrastructure/common"
	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	testAddr     = "addr_test1vzjveceurv7gc5eyp69sfcu78evp2qu3esw3hxghf8gnpas0ev5e8"
	testTxHash   = "618ab0ea32414ee087307934bfd168ff9428eb4042736b1b8f6d39aef455c212"
	testPolicyID = "64c6ea243c3133d44f2022299e74b027f02b1c13397324819e8465c7"
)

func TestTxProviderKupo_GetUtxos(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		status    int
		body      string
		expected  []cardanowallet.Utxo
		errMsg    string
		retryable bool
	}{
		{
			name:   "ada only and multi asset utxos",
			status: http.StatusOK,
			body: `[
				{"transaction_index":1,"transaction_id":"` + testTxHash + `","output_index":0,"address":"` + testAddr + `",
				 "value":{"coins":93648142,"assets":{}},"datum_hash":null,"script_hash":null,
				 "created_at":{"slot_no":1,"header_hash":"aa"},"spent_at":null},
				{"transaction_id":"` + testTxHash + `","output_index":2,
				 "value":{"coins":2000000,"assets":{"` + testPolicyID + `.5741504558":18446744073709551615}}},
				{"transaction_id":"` + testTxHash + `","output_index":3,
				 "value":{"coins":3000000,"assets":{"` + testPolicyID + `":7}}}
			]`,
			expected: []cardanowallet.Utxo{
				{Hash: testTxHash, Index: 0, Amount: 93648142},
				{Hash: testTxHash, Index: 2, Amount: 2000000, Tokens: []cardanowallet.TokenAmount{
					{Token: cardanowallet.NewToken(testPolicyID, "WAPEX"), Amount: 18446744073709551615},
				}},
				{Hash: testTxHash, Index: 3, Amount: 3000000, Tokens: []cardanowallet.TokenAmount{
					{Token: cardanowallet.NewToken(testPolicyID, ""), Amount: 7},
				}},
			},
		},
		{name: "no utxos", status: http.StatusOK, body: `[]`, expected: []cardanowallet.Utxo{}},
		{name: "bad request", status: http.StatusBadRequest, body: `{"hint":"Invalid pattern"}`,
			errMsg: "kupo status code 400: Invalid pattern"},
		{name: "bad gateway", status: http.StatusBadGateway, body: `<html></html>`,
			errMsg: "kupo status code 502", retryable: true},
		{name: "rate limited", status: http.StatusTooManyRequests, body: ``,
			errMsg: "kupo status code 429", retryable: true},
		{name: "not json", status: http.StatusOK, body: `<html></html>`, errMsg: "failed to decode kupo response"},
		{name: "invalid asset name", status: http.StatusOK,
			body:   `[{"value":{"coins":1,"assets":{"` + testPolicyID + `.zz":1}}}]`,
			errMsg: "invalid asset id"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/kupo/matches/"+testAddr || !r.URL.Query().Has("unspent") {
					http.Error(w, "unexpected request "+r.URL.String(), http.StatusTeapot)

					return
				}

				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()

			utxos, err := newTxProviderKupo(nil, server.URL+"/kupo/", 0).GetUtxos(context.Background(), testAddr)
			if tt.errMsg != "" {
				require.ErrorContains(t, err, tt.errMsg)
				require.Equal(t, tt.retryable, infracommon.IsRetryableError(err))

				return
			}

			require.NoError(t, err)
			require.Equal(t, tt.expected, utxos)
		})
	}
}

func TestTxProviderKupo_RateLimit(t *testing.T) {
	t.Parallel()

	var count atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		count.Add(1)

		_, _ = w.Write([]byte(`[]`))
	}))
	defer server.Close()

	const (
		requests          = 11
		requestsPerSecond = 20
	)

	var wg sync.WaitGroup

	start := time.Now().UTC()

	// every request has its own provider, same as in the api
	for range requests {
		wg.Add(1)

		go func() {
			defer wg.Done()

			_, err := newTxProviderKupo(nil, server.URL, requestsPerSecond).GetUtxos(context.Background(), testAddr)
			assert.NoError(t, err)
		}()
	}

	wg.Wait()

	require.GreaterOrEqual(t, time.Since(start), 490*time.Millisecond)
	require.EqualValues(t, requests, count.Load())

	// a canceled request does not wait for its turn and is not sent
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err := newTxProviderKupo(nil, server.URL, requestsPerSecond).GetUtxos(ctx, testAddr)
	require.ErrorIs(t, err, context.Canceled)
	require.EqualValues(t, requests, count.Load())
}

func TestCardanoChainConfig_CreateTxProvider(t *testing.T) {
	t.Parallel()

	t.Run("kupo serves utxos and ogmios the rest", func(t *testing.T) {
		t.Parallel()

		ogmios := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","result":{"minFeeCoefficient":44}}`))
		}))
		defer ogmios.Close()

		kupo := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`[{"transaction_id":"` + testTxHash + `","output_index":1,"value":{"coins":5}}]`))
		}))
		defer kupo.Close()

		provider, err := CardanoChainConfig{OgmiosURL: ogmios.URL, KupoURL: kupo.URL}.CreateTxProvider()
		require.NoError(t, err)

		utxos, err := provider.GetUtxos(context.Background(), testAddr)
		require.NoError(t, err)
		require.Equal(t, []cardanowallet.Utxo{{Hash: testTxHash, Index: 1, Amount: 5}}, utxos)

		params, err := provider.GetProtocolParameters(context.Background())
		require.NoError(t, err)
		require.Contains(t, string(params), `"txFeePerByte":44`)
	})

	t.Run("ogmios only without kupo url", func(t *testing.T) {
		t.Parallel()

		provider, err := CardanoChainConfig{OgmiosURL: "http://localhost:1337"}.CreateTxProvider()
		require.NoError(t, err)
		require.IsType(t, (*cardanowallet.TxProviderOgmios)(nil), provider)
	})

	t.Run("kupo alone is not enough", func(t *testing.T) {
		t.Parallel()

		_, err := CardanoChainConfig{KupoURL: "http://localhost:1442"}.CreateTxProvider()
		require.Error(t, err)
	})
}
