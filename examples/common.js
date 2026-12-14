// Set up and helpers shared by the end-to-end examples
const fs = require('fs');
const path = require('path');
const KeyRing = require('bcash/lib/primitives/keyring');
const Address = require('bcash/lib/primitives/address');
const Coin = require('bcash/lib/primitives/coin');
const MTX = require('bcash/lib/primitives/mtx');
const Script = require('bcash/lib/script/script');
const swap = require('..');
const ecies = require('../lib/ecies');

// Set NODE_URL to use your own bcash node
const swp = new swap.swp('mainnet', process.env.NODE_URL);
const bfp = new swap.bfp('mainnet', process.env.NODE_URL);
const network = swp.network;

const CONFIG_FILE = process.env.E2E_CONFIG || path.join(__dirname, 'e2e.json');

const getKey = wif => KeyRing.fromSecret(wif, 'main');
const getAddress = key => key.getKeyAddress('string', 'main');
const getTotal = utxos => utxos.reduce((total, utxo) => total + utxo.satoshis, 0);
const getByteCount = (inputs, outputs) => 10 + inputs * 148 + outputs * 34;

// Reads e2e.json, creating it with new private keys the first time
function getConfig() {
    if (!fs.existsSync(CONFIG_FILE)) {
        console.log('e2e.json file does not exist. Creating new file');
        const wifs = Array.from({ length: 5 }, () => KeyRing.generate().toSecret('main'));
        fs.writeFileSync(CONFIG_FILE, JSON.stringify({
            collectWif: wifs[0],
            collectAddress: getAddress(getKey(wifs[0])),
            wifArray: wifs.slice(1)
        }, null, 4), { mode: 0o600 });
    }
    return JSON.parse(fs.readFileSync(CONFIG_FILE));
}

// UTXOs of an address which are safe to spend as XEC: those with SLP tokens are
// left out, as spending them would burn the tokens
async function getXecUtxos(address) {
    return (await network.getUtxos(address)).filter(utxo => !utxo.slp);
}

// An output of a transaction, as a UTXO
async function getOutput(txid, vout) {
    const output = (await network.getTransaction(txid)).outputs[vout];
    return { txid, vout, satoshis: output.value, script: output.script, spentBy: output.spentBy };
}

function toCoin(utxo, script) {
    return Coin.fromOptions({
        hash: Buffer.from(utxo.txid, 'hex').reverse(),
        index: utxo.vout,
        value: utxo.satoshis,
        script
    });
}

// Builds a transaction, signing the inputs which have a key.
// inputs: [{ txid, vout, satoshis, key }], outputs: [{ address | script, value }]
function buildTx(inputs, outputs, hashType = Script.hashType.ALL) {
    const mtx = new MTX({ version: 2 });
    for (const input of inputs) {
        if (input.key)
            mtx.addCoin(toCoin(input, Script.fromPubkeyhash(input.key.getKeyHash())));
        else
            mtx.addOutpoint({ hash: Buffer.from(input.txid, 'hex').reverse(), index: input.vout });
    }
    for (const { address, script, value } of outputs)
        mtx.addOutput(script ? Script.fromRaw(script) : Address.fromString(address, 'main'), value);
    mtx.sign([...new Set(inputs.map(input => input.key).filter(Boolean))], hashType);
    return mtx;
}

// Signs the one input of a transaction which the other party left unsigned
function countersign(mtx, index, utxo, key) {
    const coin = toCoin(utxo, Script.fromPubkeyhash(key.getKeyHash()));
    mtx.scriptInput(index, coin, key);
    mtx.signInput(index, coin, key, Script.hashType.ALL);
    return mtx;
}

const broadcast = mtx => network.sendTx(mtx.toRaw().toString('hex'), false);

// The public key which signed the first input of a transaction
async function getSender(txid) {
    const tx = await network.getTransaction(txid.replace('swap:', ''));
    return Script.fromRaw(tx.inputs[0].script, 'hex').code[1].toData();
}

async function encrypt(publicKey, data) {
    const { ephemPublicKey, iv, ciphertext, mac } = await ecies.encrypt(publicKey, data);
    return Buffer.concat([ephemPublicKey, iv, ciphertext, mac]);
}

// Runs an example, exiting with an error code if it fails
function run(example) {
    example().catch(e => {
        console.error(e);
        process.exitCode = 1;
    });
}

module.exports = {
    Swp: swap.swp, Bfp: swap.bfp, utils: swap.utils, swp, bfp, network,
    getConfig, getKey, getAddress, getTotal, getByteCount,
    getXecUtxos, getOutput, buildTx, countersign, broadcast,
    getSender, encrypt, toCoin, run
};
