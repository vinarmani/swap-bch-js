const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const TX = require('bcash/lib/primitives/tx');
const { bfp: Bfp, swp: Swp, network: Network, utils } = require('..');
const ecies = require('../lib/ecies');
const Ecash = require('../lib/ecash');
const FakeNode = require('./fake-node');
// Output of version 2.1.0 (built on bitbox-sdk and eccrypto-js) for the calls below
const reference = require('./fixtures/bch-reference.json');

const WIF = 'L2UzaFZxz6ATgo4zTiNXmR9ioHbtdcyhG89cLdSZGFwdMamDV14u';
const ADDRESS = 'ecash:qpjvzz50gscheeh0fk6mnpr70zrf8lzccunyg4yehk';
const PUBKEY = '039ba933cc8a2a356c865312a419851d68f708143e2f566accd2ac705248c86786';
const WIF2 = 'KwR6LVssEsTNV238wDCqhAbtvRquNWg8425AkujYDe5pRrMg1LjE';
const ADDRESS2 = 'ecash:qqcrlpjfkjwaep56c42fnlhj3uancz8wsg6uwkf6v4';

const FEE_SCRIPT = '76a91410c1db6f3076e020974ef540199e7ae4b76fbafa88ac';
const P2SH = Buffer.from('a914' + '44'.repeat(20) + '87', 'hex');
const SIGNAL_ID = '55'.repeat(32);

const file = size => Buffer.from(Array.from({ length: size }, (_, i) => (i * 7) & 255));

const summary = tx => ({
    version: tx.version,
    outs: tx.outputs.map(output => [output.value, output.script.toRaw().toString('hex')])
});

const exchange = {
    buyOrSell: 'SELL', tokenId: '11'.repeat(32), rate: 600, reserve: true,
    exactUtxoTxId: '22'.repeat(32), exactUtxoIndex: 2, minSatsToExchange: 1000
};
const escrow = {
    oracleBfp: 'bitcoinfile:' + '33'.repeat(32), contractPartyIndex: 1, compilerId: 'jeton', compilerVersion: 'escrow',
    pubKey: PUBKEY, exactUtxoTxId: '22'.repeat(32), exactUtxoIndex: 1, terms: '0411',
    appendedScriptPubKey: FEE_SCRIPT, appendedSats: 1000
};
const outputs = [{ value: 3500, script: Buffer.from(FEE_SCRIPT, 'hex') }];
const crowdfund = { campaignUri: 'https://x.y/z', outputs: utils.outputsArrayToBuffer(outputs) };

let node, bfp, swp;

before(async () => {
    mock.method(console, 'log', () => {});
    node = await new FakeNode().start();
    bfp = new Bfp('mainnet', node.url);
    swp = new Swp('mainnet', node.url);
});

after(() => node.stop());

describe('transactions are the same as before the move to bcash', () => {
    const utxo = () => ({ txid: 'ab'.repeat(32), vout: 3, satoshis: 100000 });
    let lib, sent;

    before(() => {
        lib = new Swp('mainnet', node.url);
        // Replaces broadcasting, to see the transactions themselves
        lib.network.sendTxWithRetry = async hex => {
            const tx = TX.fromRaw(hex, 'hex');
            sent.push(summary(tx));
            return tx.txid();
        };
    });

    for (const [type, name, config] of [[1, 'exchange', exchange], [2, 'escrow', escrow], [3, 'crowdfund', crowdfund]]) {
        test(name + ' signal', async () => {
            sent = [];
            const funding = type === 3 ? [utxo(), { ...utxo(), vout: 4 }] : utxo();
            await lib.uploadSignal(type, funding, ADDRESS, WIF, { ...config });
            assert.deepEqual(sent, reference[name]);
        });
    }

    for (const [type, p2sh, inputsOnly] of [[1, null, false], [2, P2SH, false], [3, null, true]]) {
        test('payment of type ' + type, async () => {
            sent = [];
            await lib.uploadPayment(utxo(), ADDRESS, WIF, file(500), SIGNAL_ID, ADDRESS2, p2sh, inputsOnly,
                null, null, null, null, 0);
            assert.deepEqual(sent, reference['payment' + type]);
        });
    }
});

describe('ECIES', () => {
    const key = Ecash.privateKeyFromWIF(WIF2, 'mainnet');

    test('decrypts what eccrypto-js encrypted', async () => {
        const struct = utils.convertToEncryptStruct(Buffer.from(reference.ecies, 'hex'));
        assert.equal((await ecies.decrypt(key, struct)).toString(), 'hello ecash');
    });

    test('decrypts its own messages, and only unaltered ones with the right key', async () => {
        const secp256k1 = require('bcrypto/lib/secp256k1');
        const struct = await ecies.encrypt(secp256k1.publicKeyCreate(key), file(500));
        assert.deepEqual(await ecies.decrypt(key, struct), file(500));
        await assert.rejects(ecies.decrypt(Ecash.privateKeyFromWIF(WIF, 'mainnet'), struct), /Bad MAC/);
        struct.ciphertext[0] ^= 1;
        await assert.rejects(ecies.decrypt(key, struct), /Bad MAC/);
    });
});

describe('signals', () => {
    // Such transactions exist on the chain, and anyone can send one to an address
    test('which are incomplete do not hide the others', async () => {
        const address = 'ecash:pqcnzvf3xycnzvf3xycnzvf3xycnzvf3xy6cat5ste';
        await swp.network.sendTx(Ecash.toHex(Ecash.buildTx([{ ...node.fund(ADDRESS, 10000), wif: WIF }], [
            { script: Buffer.from('6a045357500001010101' + '20' + '11'.repeat(32), 'hex'), value: 0 },
            { address, value: 5000 }
        ], 'mainnet')));
        const uri = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF, exchange, address);
        assert.deepEqual((await swp.bitdb.getSignalMetadata(1, null, null, address)).map(s => s.URI), [uri]);
    });

    test('are found by txid and by address', async () => {
        const first = await swp.uploadSignal(1, [node.fund(ADDRESS, 5000), node.fund(ADDRESS, 5000)], ADDRESS, WIF, exchange, ADDRESS2);
        const second = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF,
            { ...exchange, tokenId: '99'.repeat(32) }, ADDRESS2);

        assert.deepEqual(await swp.bitdb.getSignalMetadata(1, first), {
            timestamp: 'unconfirmed', tokenId: '11'.repeat(32), buyOrSell: 'SELL', rate: 600, reserves: true,
            exactUtxoTxId: '22'.repeat(32), exactUtxoIndex: 2, minSatsToExchange: 1000, URI: first
        });
        const uris = async (...args) => (await swp.bitdb.getSignalMetadata(1, null, ...args)).map(s => s.URI);
        assert.deepEqual(await uris(null, ADDRESS2), [first, second]);
        assert.deepEqual(await uris(null, ADDRESS2.replace('ecash:', '')), [first, second]);
        assert.deepEqual(await uris('99'.repeat(32), ADDRESS2), [second]);
        await assert.rejects(uris('99'.repeat(32)), /address is required/);
        await assert.rejects(swp.bitdb.getSignalMetadata(2, first), /File not found/);
    });

    test('for escrow and crowdfund are read back', async () => {
        const escrowUri = await swp.uploadSignal(2, node.fund(ADDRESS, 10000), ADDRESS, WIF, { ...escrow });
        assert.deepEqual(await swp.bitdb.getSignalMetadata(2, escrowUri),
            { timestamp: 'unconfirmed', ...escrow, URI: escrowUri });
        const crowdfundUri = await swp.uploadSignal(3, node.fund(ADDRESS, 10000), ADDRESS, WIF, crowdfund);
        assert.deepEqual(await swp.bitdb.getSignalMetadata(3, crowdfundUri),
            { timestamp: 'unconfirmed', campaignUri: 'https://x.y/z', outputs, URI: crowdfundUri });
    });
});

describe('payments', () => {
    const upload = (data, signalId, p2sh = null, inputsOnly = false) => swp.uploadPayment(node.fund(ADDRESS, 100000),
        ADDRESS, WIF, data, signalId, ADDRESS2, p2sh, inputsOnly, null, null, null, null, 0);

    // 200 bytes is one chunk which needs its own transaction, and 4000 is more than 16 chunks
    for (const size of [1, 50, 200, 221, 500, 4000]) {
        test(`of ${size} bytes are uploaded and downloaded again`, async () => {
            for (const p2sh of [null, P2SH]) {
                const uri = await upload(file(size), SIGNAL_ID, p2sh);
                assert.deepEqual((await swp.downloadTx(uri)).fileBuf, file(size));
            }
        });
    }

    test('are decrypted', async () => {
        const publicKey = require('bcrypto/lib/secp256k1').publicKeyCreate(Ecash.privateKeyFromWIF(WIF2, 'mainnet'));
        const { ephemPublicKey, iv, ciphertext, mac } = await ecies.encrypt(publicKey, file(300));
        const uri = await upload(Buffer.concat([ephemPublicKey, iv, ciphertext, mac]), SIGNAL_ID);
        assert.deepEqual((await swp.downloadTx(uri, WIF2)).fileBuf, file(300));
        await assert.rejects(swp.downloadTx(uri, WIF), /Bad MAC/);
    });

    test('are found by txid, address and signal', async () => {
        const signal = await swp.uploadSignal(2, node.fund(ADDRESS, 10000), ADDRESS, WIF, { ...escrow }, ADDRESS2);
        const signalId = signal.replace('swap:', '');
        const uri = await upload(file(300), signalId, P2SH);
        const expected = {
            timestamp: 'unconfirmed', signalId, totalChunks: 2, p2shScriptPubKey: P2SH.toString('hex'), URI: uri
        };
        assert.deepEqual(await swp.bitdb.getPaymentMetadata(2, uri), expected);
        assert.deepEqual(await swp.bitdb.getPaymentMetadata(2, null, signal), [expected]);
        assert.deepEqual(await swp.bitdb.getPaymentMetadata(2, null, signal, ADDRESS2), [expected]);
        await assert.rejects(swp.bitdb.getPaymentMetadata(1, null, signal), /File not found/);
        await assert.rejects(swp.bitdb.getPaymentMetadata(2, null, 'ff'.repeat(32)), /Signal not found/);
    });

    test('reject what is not a payment', () => {
        assert.throws(() => swp.parsebfpDataOpReturn('6a04000000000101'), /Not a SWaP OP_RETURN/);
        assert.throws(() => swp.parsebfpDataOpReturn('6a0453575000010101 01'.replace(' ', '')), /Not a SWaP transaction/);
        assert.throws(() => swp.parsebfpDataOpReturn('6a045357500001020101'), /Not a complete/);
    });
});

describe('files and network', () => {
    test('uploads a file and downloads it again', async () => {
        const uri = await bfp.uploadFile(node.fund(ADDRESS, 100000), ADDRESS, WIF, file(700), 'name', '.bin',
            null, null, null, null, null, null, null, 0);
        const result = await bfp.downloadFile(uri);
        assert.equal(result.passesHashCheck, true);
        assert.deepEqual(result.fileBuf, file(700));
    });

    test('lists UTXOs of many addresses, with their tokens and without SWaP and BFP outputs', async () => {
        const network = new Network('mainnet', node.url);
        const addresses = ['ecash:qqeryv3jxgeryv3jxgeryv3jxgeryv3jxgqslszflx', 'ecash:qqenxvenxvenxvenxvenxvenxvenxvenxv28q7ljhk'];
        const coin = node.fund(addresses[0], 1000);
        const token = node.fund(addresses[1], 546, { height: -1, slp: { tokenId: '11'.repeat(32), value: '5' } });
        const signal = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF, exchange, addresses[0]);

        const txids = utxos => utxos.map(utxo => utxo.txid);
        const all = await network.getUtxos(addresses);
        assert.deepEqual(txids(all), [signal.replace('swap:', ''), coin.txid, token.txid]);
        assert.equal(all[2].slp.value, '5');
        assert.deepEqual(txids(await network.getUtxos(addresses, true)), [coin.txid, token.txid]);
        assert.equal(await network.getLastUtxo(addresses[1]), undefined);
        await assert.rejects(network.getUtxos('bitcoincash:qpjvzz50gscheeh0fk6mnpr70zrf8lzccu2fu7lr3p'), /Not a valid eCash/);
    });
});
