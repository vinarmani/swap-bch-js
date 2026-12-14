# swap-bch-js

swap-bch-js is a JavaScript Library for building transactions for the [Signal, Watch, and Pay (SWaP) Protocol](https://github.com/vinarmani/swap-protocol/blob/master/swap-protocol-spec.md) on eCash (XEC).  The library is a fork of [bitcoinfilesjs](https://github.com/simpleledger/BitcoinFilesJS) and also supports the Bitcoin Files Protocol (BFP). Methods for uploading and downloading files are provided [per the BFP specification](https://github.com/simpleledger/slp-specification/blob/master/bitcoinfiles.md).  Transactions are built with [bcash](https://github.com/badger-cash/bcash).

# SWaP Protocol Reference

This library is reference code for the [Signal, Watch, and Pay (SWaP) Protocol](https://github.com/vinarmani/swap-protocol/blob/master/swap-protocol-spec.md). The [end-to-end examples](https://github.com/vinarmani/swap-bch-js/tree/master/examples) in this repository contain the full code necessary for the SWaP Signal and Payment message classes and types described in the protocol specification. Please reference these examples when building or testing your own applications.

# Installation

#### For node.js
`yarn add https://github.com/vinarmani/swap-bch-js.git`

Use yarn: npm does not install all the dependencies of bcash when it comes from git.

#### For browser
`yarn build` creates `dist/swap-bch-js.min.js`, which adds the library to the page as `swap`. A web page can only use a node which sends CORS headers (`cors: true` in bcash's configuration). The default node does not send them.

# Network

The library talks to a [bcash](https://github.com/badger-cash/bcash) node, `https://ecash.badger.cash:8332` by default. To use your own (with `index-tx`, `index-address` and `index-slp` enabled), pass its URL as the second argument: `new Swp('mainnet', 'http://localhost:8332')`.

# Upgrading from 2.1

Version 3.0 works on eCash instead of Bitcoin Cash, and BITBOX, BitDB and bchd are gone:
* `new Swp(bitbox, network, bchdUrl)` is now `new Swp(network, nodeUrl)`, and the same goes for `bfp` and `network`.
* Addresses are eCash addresses (`ecash:`).
* A node cannot search the whole blockchain like BitDB did. `swp.bitdb.getSignalMetadata()` and `getPaymentMetadata()` need either a txid or the address the messages were sent to (the new fourth argument). The payments for a signal are found at the address which the signal was sent to.
* UTXOs from `network.getUtxos()` have an `slp` property when they hold SLP tokens. `network.getTransaction()` returns transactions in the format of bcash.

# Example Signal Downloads

```javascript
const swap = require('swap-bch-js');
const swp = new swap.swp();

(async function(){
    // Exchange
    const exchangeMetadata = await swp.bitdb.getSignalMetadata(1, "3bebd6590b0870e13a65fbb6a59e891ec06cd2f1c162f2b3c034d8b1e1ae88b9");
    console.log('exchange metadata: ', exchangeMetadata);

    // Escrow
    const escrowMetadata = await swp.bitdb.getSignalMetadata(2, "bf61de60236caac6b6915758de7fdc9226eb018c416d16be6bccb642a8046113");
    console.log('escrow metadata: ', escrowMetadata);

    // All the escrow signals sent to an address, and only those for an oracle
    const address = "ecash:qrd8gqndvunyczk0ah3caqczwp800kx0kgp860yr0c";
    const escrowByAddress = await swp.bitdb.getSignalMetadata(2, null, null, address);
    console.log('escrow signals at address: ', escrowByAddress.length);
    const escrowByOracle = await swp.bitdb.getSignalMetadata(2, null, "8ae912636a79f88d1f0888947b28db320fb9d67e5e9fd3d7adc6c51da85a0edd", address);
    console.log('escrow by oracle metadata: ', escrowByOracle);

    // Crowdfund
    const crowdfundMetadata = await swp.bitdb.getSignalMetadata(3, "565c84990aacfbd006d4ed2ee14bfb0f3bb27a84a6c9adcabccb6fb8e17e64c5");
    console.log('crowdfund metadata: ', crowdfundMetadata);
})();
```

# Example Exchange Offer Signal Upload
Full exchange end-to-end example in [examples directory](https://github.com/vinarmani/swap-bch-js/blob/master/examples/e2e_exchange.js)

```javascript
const swap = require('swap-bch-js');
const Swp = swap.swp;
const swp = new Swp();

(async function(){
    // 1 - Set the funding address and WIF
    const fundingWif = 'L3TS24MB1RhG3tcod2se7ik59WQRsUFkDiG8S2QNaPsapby7DmjR';
    const fundingAddress = 'ecash:qph0kpwqv4wex957luce2xt5aca9xle0kqhwmfj7ks';

    const msgType = 1; // exchange;

    // 2 - estimate upload cost for funding the transaction
    const config = {
        msgClass: 1,
        msgType: msgType,
        tokenId: 'c4b0d62156b3fa5c8f3436079b5394f7edc1bef5dc1cd2f9d0c4d46f82cca479',
        buyOrSell: 'BUY',
        rate: 280000,
        reserve: false,
        exactUtxoTxId: '9a1a5be139ee12e487ea34e5ff62d90995946f876227be056d5d088a79a302ee', // txid of the UTXO to spend
        exactUtxoIndex: 1, // index (vout) of the UTXO you want to spend in the exchange
        minSatsToExchange: 140000
    };
    const uploadCost = Swp.calculateFileUploadCost(0, config); // No file included in this tx
    console.log('upload cost: ', uploadCost);

    // 3 - Make sure address above is funded with the amount equal to the uploadCost,
    // without using UTXOs which hold SLP tokens
    const utxos = await swp.network.getUtxos(fundingAddress);
    const fundingUtxos = utxos.filter(utxo => !utxo.slp);
    const availableSats = fundingUtxos.reduce((total, utxo) => total + utxo.satoshis, 0);
    if(availableSats < uploadCost)
        throw new Error('Insufficient funds in '+fundingAddress+' to send offer signal. Needed: '+uploadCost);

    // 4 - upload the signal
    const signalId = await swp.uploadSignal(msgType, fundingUtxos, fundingAddress, fundingWif, config);
    console.log('Offer Signal Id: ', signalId);
})();
```

# Example Escrow Offer Signal Upload
Full escrow end-to-end example in [examples directory](https://github.com/vinarmani/swap-bch-js/blob/master/examples/e2e_escrow.js)

```javascript
const swap = require('swap-bch-js');
const Swp = swap.swp;
const swp = new Swp();

(async function(){
    // 1 - Set the funding address and WIF
    const fundingWif = 'L3TS24MB1RhG3tcod2se7ik59WQRsUFkDiG8S2QNaPsapby7DmjR';
    const fundingAddress = 'ecash:qph0kpwqv4wex957luce2xt5aca9xle0kqhwmfj7ks';

    const msgType = 2; // escrow;

    // 2 - estimate upload cost for funding the transaction
    const config = {
        msgClass: 1,
        msgType: msgType,
        oracleBfp: '8ae912636a79f88d1f0888947b28db320fb9d67e5e9fd3d7adc6c51da85a0edd',
        compilerId: 'jeton',
        compilerVersion: 'escrow',
        contractPartyIndex: 1,
        pubKey: '025d8a5fb65c9171946a17b791279862d85e7fe88ea194f85ff95de15388c7e666',
        exactUtxoTxId: '3bebd6590b0870e13a65fbb6a59e891ec06cd2f1c162f2b3c034d8b1e1ae88b9',
        exactUtxoIndex: 1,
        terms: '2102c3e42dd2a3806f1bc9a9f32c3a97b872ed03ce8a779242b8bf2dba636ce655b0', // see utils.termsArrayToBuffer()
        appendedScriptPubKey: '76a91410c1db6f3076e020974ef540199e7ae4b76fbafa88ac',
        appendedSats: 1000
    };
    const uploadCost = Swp.calculateFileUploadCost(0, config); // No file included in this tx
    console.log('upload cost: ', uploadCost);

    // 3 - Make sure address above is funded with the amount equal to the uploadCost,
    // without using UTXOs which hold SLP tokens
    const utxos = await swp.network.getUtxos(fundingAddress);
    const fundingUtxos = utxos.filter(utxo => !utxo.slp);
    const availableSats = fundingUtxos.reduce((total, utxo) => total + utxo.satoshis, 0);
    if(availableSats < uploadCost)
        throw new Error('Insufficient funds in '+fundingAddress+' to send offer signal. Needed: '+uploadCost);

    // 4 - upload the signal
    const signalId = await swp.uploadSignal(msgType, fundingUtxos, fundingAddress, fundingWif, config);
    console.log('Offer Signal Id: ', signalId);
})();
```

# Example Crowdfund Offer Signal Upload
Full crowdfunding end-to-end example in [examples directory](https://github.com/vinarmani/swap-bch-js/blob/master/examples/e2e_cf.js)

```javascript
const swap = require('swap-bch-js');
const Swp = swap.swp;
const swp = new Swp();

(async function(){
    // 1 - Set the funding address and WIF
    const fundingWif = 'L3TS24MB1RhG3tcod2se7ik59WQRsUFkDiG8S2QNaPsapby7DmjR';
    const fundingAddress = 'ecash:qph0kpwqv4wex957luce2xt5aca9xle0kqhwmfj7ks';

    const msgType = 3; // crowdfund;
    const outputs = swap.utils.outputsArrayToBuffer([
        {
            script: Buffer.from('76a914da74026d67264c0acfede38e8302704ef7d8cfb288ac', 'hex'),
            value: 100000
        },
        {
            script: Buffer.from('76a914ac656e2dd5378ca9c45fd5cd44aa7da87c7bfa8288ac', 'hex'),
            value: 150000
        }
    ]);

    // 2 - estimate upload cost for funding the transaction
    const config = {
        msgClass: 1,
        msgType: msgType,
        campaignUri: 'https://swapcrowdfund.com/somecampaign',
        outputs: outputs
    };
    const uploadCost = Swp.calculateFileUploadCost(0, config); // No file included in this tx
    console.log('upload cost: ', uploadCost);

    // 3 - Make sure address above is funded with the amount equal to the uploadCost,
    // without using UTXOs which hold SLP tokens
    const utxos = await swp.network.getUtxos(fundingAddress);
    const fundingUtxos = utxos.filter(utxo => !utxo.slp);
    const availableSats = fundingUtxos.reduce((total, utxo) => total + utxo.satoshis, 0);
    if(availableSats < uploadCost)
        throw new Error('Insufficient funds in '+fundingAddress+' to send offer signal. Needed: '+uploadCost);

    // 4 - upload the signal
    const signalId = await swp.uploadSignal(msgType, fundingUtxos, fundingAddress, fundingWif, config);
    console.log('Offer Signal Id: ', signalId);
})();
```

# Development

`yarn install`, then `yarn test`. The tests run the library and the end-to-end examples against an in-memory node which verifies every transaction.
