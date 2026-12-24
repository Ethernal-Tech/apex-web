# Cardano API for Apex Bridge usage written in Go

# How to generate config files for Reactor
All options
``` shell
$ go run ./main.go generate-configs \      
		--output-dir "<path to config jsons output directory>" \
		--output-file-name "<config json output file name>.json" \
		--prime-network-id <network id of prime network> \
		--prime-network-magic <network magic of prime network> \
		--prime-ogmios-url "<ogmios URL for prime network>" \
		--prime-blockfrost-url "<blockfrost URL for prime network>" \
		--prime-blockfrost-api-key "<blockfrost API key for prime network>" \
		--prime-socket-path "<socket path for prime network>" \
		--prime-ttl-slot-inc <ttl slot increment for prime> \
		--vector-network-id <network id of vector network> \
		--vector-network-magic <network magic of vector network> \
		--vector-ogmios-url "<ogmios URL for vector network>" \
		--vector-blockfrost-url "<blockfrost URL for vector network>" \
		--vector-blockfrost-api-key "<blockfrost API key for vector network>" \
		--vector-socket-path "<socket path for vector network>" \
		--vector-ttl-slot-inc <ttl slot increment for vector> \
		--vector-is-enabled <chain enable flag for vector> \
		--nexus-is-enabled <chain enable flag for nexus> \
		--logs-path "<path to where logs will be stored>" \
		--utxo-cache-timeout <how long should utxos be locked> \
		--oracle-api-url <URL of Oracle API> \
		--oracle-api-key <API Key of Oracle API> \
		--api-port <port at which API should run> \
		--api-keys "<api key 1>" \
		--api-keys "<api key 2>" \
		--utxo-cache-keys "<utxo cache key 1>" \
		--utxo-cache-keys "<utxo cache key 2>"
```

Minimal example
``` shell
$ go run ./main.go generate-configs \
		--prime-network-magic 142 \
		--prime-blockfrost-url "https://cardano-preview.blockfrost.io/api/v0" \
		--vector-network-magic 242 \
		--vector-blockfrost-url "https://cardano-preview.blockfrost.io/api/v0" \
		--oracle-api-url "http://bridge-api-testnet.apexfusion.org:10003" \
		--oracle-api-key "oracle_api_key_1" \
		--api-keys "cardano_api_key_1"\
		--utxo-cache-keys "utxo_cache_api_key_1" \
```

Full example
``` shell
$ go run main.go generate-configs\
		--output-dir "."\
		--output-file-name "config.json"\
		--prime-network-id 0\
		--prime-network-magic 3311\
		--prime-blockfrost-url "https://blockfrost-m1.demeter.run"\
		--prime-blockfrost-api-key "test_demeter_api_key_1"\
		--vector-network-id 2\
		--vector-network-magic 1127\
		--vector-ogmios-url "http://ogmios.vector.testnet.apexfusion.org:1337"\
		--vector-is-enabled \
		--nexus-is-enabled \
		--logs-path "./logs"\
		--utxo-cache-timeout 1m30s\
		--oracle-api-url "http://bridge-api-testnet.apexfusion.org:10003" \
		--oracle-api-key "oracle_api_key_1" \
		--api-port 41000\
		--api-keys "cardano_api_key_1"\
		--utxo-cache-keys "utxo_cache_api_key_1"
```

# How to generate config files for Skyline
All options
``` shell
$ go run ./main.go generate-configs skyline \      
		--output-dir "<path to config jsons output directory>" \
		--output-file-name "<config json output file name>.json" \
		--prime-network-id <network id of prime network> \
		--prime-network-magic <network magic of prime network> \
		--prime-bridging-address "<bridging address for prime network>" \
		--prime-bridging-fee-address "<bridging fee address for prime network>" \
		--prime-treasury-address "<treasury address for prime network>" \
		--prime-ogmios-url "<ogmios URL for prime network>" \
		--prime-blockfrost-url "<blockfrost URL for prime network>" \
		--prime-blockfrost-api-key "<blockfrost API key for prime network>" \
		--prime-socket-path "<socket path for prime network>" \
		--prime-ttl-slot-inc <ttl slot increment for prime> \
		--cardano-network-id <network id of cardano network> \
		--cardano-network-magic <network magic of cardano network> \
		--cardano-bridging-address "<bridging address for cardano network>" \
		--cardano-bridging-fee-address "<bridging fee address for cardano network>" \
		--cardano-treasury-address "<treasury address for cardano network>" \
		--cardano-ogmios-url "<ogmios URL for cardano network>" \
		--cardano-blockfrost-url "<blockfrost URL for cardano network>" \
		--cardano-blockfrost-api-key "<blockfrost API key for cardano network>" \
		--cardano-socket-path "<socket path for cardano network>" \
		--cardano-ttl-slot-inc <ttl slot increment for cardano> \
		--vector-network-id <network id of vector network> \
		--vector-network-magic <network magic of vector network> \
		--vector-bridging-address "<bridging address for vector network>" \
		--vector-bridging-fee-address "<bridging fee address for vector network>" \
		--vector-treasury-address "<treasury address for vector network>" \
		--vector-ogmios-url "<ogmios URL for vector network>" \
		--vector-blockfrost-url "<blockfrost URL for vector network>" \
		--vector-blockfrost-api-key "<blockfrost API key for vector network>" \
		--vector-socket-path "<socket path for vector network>" \
		--vector-ttl-slot-inc <ttl slot increment for vector> \
		--logs-path "<path to where logs will be stored>" \
		--utxo-cache-timeout <how long should utxos be locked> \
		--oracle-api-url <URL of Oracle API> \
		--oracle-api-key <API Key of Oracle API> \
		--api-port <port at which API should run> \
		--api-keys "<api key 1>" \
		--api-keys "<api key 2>" \
		--utxo-cache-keys "<utxo cache key 1>" \
		--utxo-cache-keys "<utxo cache key 2>" \
		--prime-cardano-token-name "<wrapped token name for Cardano Ada>" \
		--cardano-prime-token-name "<wrapped token name for Prime Apex>"
```

Minimal example
``` shell
$ go run ./main.go generate-configs skyline \
		--prime-network-id 0\
		--prime-network-magic 3311 \
		--prime-bridging-address "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv" \
		--prime-bridging-fee-address "addr_test1wq5dw0g9mpmjy0xd6g58kncapdf6vgcka9el4llhzwy5vhqz80tcq" \
		--prime-treasury-address "<treasury address for prime network>" \
		--prime-blockfrost-url "https://cardano-preview.blockfrost.io/api/v0" \
		--cardano-network-id 0\
		--cardano-network-magic 3311 \
		--cardano-bridging-address "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv" \
		--cardano-bridging-fee-address "addr_test1wq5dw0g9mpmjy0xd6g58kncapdf6vgcka9el4llhzwy5vhqz80tcq" \
		--cardano-treasury-address "<treasury address for cardano network>" \
		--cardano-blockfrost-url "https://cardano-preview.blockfrost.io/api/v0" \
		--vector-network-id 0\
		--vector-network-magic 3311 \
		--vector-bridging-address "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv" \
		--vector-bridging-fee-address "addr_test1wq5dw0g9mpmjy0xd6g58kncapdf6vgcka9el4llhzwy5vhqz80tcq" \
		--vector-treasury-address "<treasury address for vector network>" \
		--vector-blockfrost-url "https://cardano-preview.blockfrost.io/api/v0" \
		--oracle-api-url "http://bridge-api-testnet.apexfusion.org:10003" \
		--oracle-api-key "oracle_api_key_1" \
		--api-keys "cardano_api_key_1"\
		--utxo-cache-keys "utxo_cache_api_key_1" \
		--prime-cardano-token-name 29f8873beb52e126f207a2dfd50f7cff556806b5b4cba9834a7b26a8.4b6173685f546f6b656e \
		--cardano-prime-token-name 29f8873beb52e126f207a2dfd50f7cff556806b5b4cba9834a7b26a8.Route3
```

Full example
``` shell
$ go run main.go generate-configs skyline \
		--output-dir "."\
		--output-file-name "config.json"\
		--prime-network-id 0\
		--prime-network-magic 3311\
		--prime-bridging-fee-address "addr_test1wpp9wrzm5249ksfucal6f9rdth9y0rlwecu0r608gysjmcsf764mj"\
		--prime-treasury-address "<treasury address for prime network>" \
		--prime-blockfrost-url "https://blockfrost-m1.demeter.run"\
		--prime-blockfrost-api-key "test_demeter_api_key_1"\
		--cardano-network-id 0\
		--cardano-network-magic 2\
		--cardano-bridging-fee-address "addr_test1wz3q8gnjsuyf7etplmcuw8rfusckmn5dmjwnhwdsap6savqcx8xg3"\
		--cardano-treasury-address "<treasury address for cardano network>" \
		--cardano-ogmios-url "http://preview-services-skyline.testnet.ethernal.work:1733"\
		--vector-network-id 0\
		--vector-network-magic 2\
		--vector-bridging-fee-address "addr_test1wz3q8gnjsuyf7etplmcuw8rfusckmn5dmjwnhwdsap6savqcx8xg3"\
		--vector-treasury-address "<treasury address for vector network>" \
		--vector-ogmios-url "http://preview-services-skyline.testnet.ethernal.work:1733"\
		--vector-is-enabled\
		--nexus-is-enabled\
		--bitcoin-is-enabled\
		--bitcoin-network "testnet4"\
		--bitcoin-api-url "https://mempool.space/testnet4/api"\
		--chain-ids-config "./chainIDsConfig.json"\
		--logs-path "./logs"\
		--utxo-cache-timeout 1m30s\
		--oracle-api-url "http://validators-oracle-api-skyline.testnet.ethernal.work" \
		--oracle-api-key "oracle_api_key_1" \
		--api-port 41002\
		--api-keys "cardano_api_key_1"\
		--utxo-cache-keys "utxo_cache_api_key_1"
```

# How to start cardano api
``` shell
$ go run main.go run-cardano-api --config "./config.json"
```

# Bitcoin
Bitcoin needs no node, only an Esplora-style REST API such as `https://mempool.space/testnet4/api`,
`https://blockstream.info/api` or a self-hosted one:
```json
"chainIDsConfigPath": "./chainIDsConfig.json",
"bitcoinChains": {
    "bitcoin": {
        "isEnabled": true,
        "chainSpecific": {
            "network": "testnet4",
            "apiUrl": "https://mempool.space/testnet4/api",
            "apiRequestsPerSecond": 5
        }
    }
}
```
- `chainIDsConfigPath` is the chain IDs file apex-bridge uses: a deposit carries the number of the destination chain.
- `POST /api/CardanoTx/GetBitcoinBridgingTxFee` and `POST /api/CardanoTx/CreateBitcoinBridgingTx` return the fees and
  the deposit as an unsigned PSBT. `POST /api/Bitcoin/SubmitTx` takes it signed and broadcasts it.
- All amounts are in satoshis. An amount bridged to a Cardano chain is rounded down to a multiple of 100 satoshis.
- Only confirmed funds of the sender are spent. The API can not tell which UTXOs carry inscriptions or runes, so the
  caller must use the payment address of the wallet or list those UTXOs in `skipUtxos`.

# Bridging transaction indexer
When the optional `indexer` section is present in the config, cardano api tracks bridging requests on source chains
(without waiting for confirmations) and exposes them on `GET /api/BridgingTx/GetNew?after=<seq>&limit=<n>`.
Web-api pulls them from there and stores them as `Pending` bridging transactions.

Per-chain keys match the ones in apex-bridge oracle configs, so RPC related settings can be copied over unchanged.
Durations are in nanoseconds.
```json
"indexer": {
    "dbsPath": "./indexer-dbs",
    "chainIDsConfigPath": "./chainIDsConfig.json",
    "retentionPeriod": 259200000000000,
    "cardanoChains": {
        "prime": {
            "networkAddress": "relay.prime.example:3001",
            "startSlot": 1000,
            "startBlockHash": "<hash of the block at startSlot>"
        }
    },
    "ethChains": {
        "nexus": {
            "nodeUrl": "https://rpc.nexus.example",
            "gatewayAddress": "0x...",
            "startBlockNumber": 100000,
            "syncBatchSize": 20,
            "poolIntervalMs": 5000,
            "rescanConfirmationStrategy": "finalized",
            "rescanInterval": 300000000000,
            "rescanMaxBlocks": 200
        }
    },
    "solanaChains": {
        "solana": {
            "commitment": "confirmed",
            "trackerStartSlot": 1000,
            "chainHeadTargetBlockCount": 30,
            "chainHeadSlotOffset": 80,
            "rpcMethodLimitsConfig": "./rpcMethodLimits.json"
        }
    },
    "bitcoinChains": {
        "bitcoin": {
            "pollInterval": 30000000000,
            "maxBlockDepth": 432
        }
    }
}
```
- Cardano chains must also be defined in `cardanoChains` (network magic is taken from there). `networkAddress` is a
  cardano-node relay (node-to-node), the same one apex-bridge uses for its indexer. Ogmios can not be used for indexing.
- The connection to the relay can use mutual TLS by adding a `networkTls` object to the chain (same key as in
  apex-bridge oracle configs): `"networkTls": {"caFile": "/certs/ca.pem", "certFile": "/certs/client.pem", "keyFile": "/certs/client.key"}`.
  Only the CAs in `caFile` are trusted (at most 2, for CA rotation) and TLS 1.3 is required. `serverName` is optional
  and defaults to the host part of `networkAddress` (`host:port` is then required). Unix sockets can not use TLS.
  cardano-node has no TLS of its own, so the relay side needs a TLS terminator that checks the client certificate;
  apex-bridge has a stunnel setup and a cert generation script in `scripts/cardano-node-tls`. The files are checked at startup and read again on every reconnect,
  so certificates can be rotated without a restart.
- Cardano blocks are indexed with the block indexer from cardano-infrastructure, without confirmations and with deep
  rollbacks allowed (`allowDeepRollback`). Its state is kept in `cardano_<chainID>.db`; the start point is used only
  while that database is empty.
- Solana chains must also be defined in `solanaChains`. RPC endpoint and program default to its `chainSpecific`
  values and can be overridden with `txProviderEndpoint` and `trackedProgram`.
- Bitcoin chains must also be defined in `bitcoinChains`. Every `pollInterval` the unspent outputs of the bridging
  addresses are read from its REST API, and the new ones with a deposit note are indexed, already from the mempool.
  Deposits deeper than `maxBlockDepth` blocks are ignored, so that a restart does not index old ones again.
  A deposit replaced by its sender (RBF) is indexed as another tx.
- EVM logs are tracked with zero confirmations. Every `rescanInterval` (and after each restart) blocks after the safe
  block (`finalized`, or latest - `rescanNumBlockConfirmations`) are read again, so txs moved by reorgs are not missed.
- `chainIDsConfigPath` points to the same chain IDs file apex-bridge uses (`{"chainIDs": [...]}`).
- Output of block syncers and event trackers is written to `<chainID>-indexer.log` next to the main log file
  (same as in apex-bridge). Its level can be set with `indexer.logLevel` (hclog levels, e.g. `3` for info);
  by default the app log level is used. Newly indexed txs and tracker restarts are logged to the main log.

# Telemetry
Indexer progress can be exported to Prometheus, the same way apex-bridge does it. Telemetry is enabled when
`telemetry.prometheusAddr` is set; metrics are then served on `http://<prometheusAddr>/metrics`.
```json
"telemetry": {
    "prometheusAddr": "0.0.0.0:5001",
    "pullTime": 10000000000
}
```
- `cardano_api_indexers_block_counter_<chainID>` is increased whenever the indexer of a chain moves to a new block
  (Cardano and Solana slot, EVM block number), checked every `pullTime` (nanoseconds, 10s by default). A counter
  that stops increasing means the indexer of that chain is stuck. A chain appears only after its first new block.
- `cardano_api_bridging_txs_unpulled` is the number of indexed bridging txs web-api has not pulled yet (the last
  assigned sequence number minus `after` of the latest `GetNew` request), updated every `pullTime`. Web-api pulls
  every few seconds, so a value above zero for several minutes means it stopped pulling. It is not reported until
  the first `GetNew` request after start.
- Works only together with the `indexer` section.
