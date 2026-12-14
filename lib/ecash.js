const NodeClient = require('bcash/lib/client/node');
const KeyRing = require('bcash/lib/primitives/keyring');
const Address = require('bcash/lib/primitives/address');
const Coin = require('bcash/lib/primitives/coin');
const MTX = require('bcash/lib/primitives/mtx');
const TX = require('bcash/lib/primitives/tx');
const Script = require('bcash/lib/script/script');
const Network = require('bcash/lib/protocol/network');
const sha256 = require('bcrypto/lib/sha256');

const DEFAULT_NODE_URL = 'https://ecash.badger.cash:8332';

// Everything the library needs from bcash: hashing, transaction building and
// the HTTP client for a bcash node (which needs its address and tx indexes).
class Ecash {

    // Accepts 'mainnet' as well as the names used by bcash (main, testnet, regtest)
    static getNetwork(network) {
        return Network.get(network === 'mainnet' ? 'main' : network);
    }

    static createClient(nodeUrl) {
        return new NodeClient({ url: nodeUrl || DEFAULT_NODE_URL, timeout: 30000 });
    }

    static checkAddress(address, network) {
        try {
            Address.fromString(address, Ecash.getNetwork(network));
        } catch (e) {
            throw new Error('Not a valid eCash address: ' + address);
        }
    }

    static sha256(data) {
        return sha256.digest(Buffer.from(data));
    }

    static privateKeyFromWIF(wif, network) {
        return KeyRing.fromSecret(wif, Ecash.getNetwork(network)).getPrivateKey();
    }

    // Size in bytes of a transaction with only P2PKH inputs and outputs
    static getByteCount(inputs, outputs) {
        return 10 + inputs * 148 + outputs * 34;
    }

    // inputs: [{ txid, vout, satoshis, wif }] (P2PKH, signed with SIGHASH_ALL)
    // outputs: [{ address | script, value }] (script is a Buffer)
    static buildTx(inputs, outputs, network) {
        network = Ecash.getNetwork(network);
        const mtx = new MTX({ version: 2 });

        const rings = inputs.map(input => {
            const ring = KeyRing.fromSecret(input.wif, network);
            mtx.addCoin(Coin.fromOptions({
                hash: Buffer.from(input.txid, 'hex').reverse(),
                index: input.vout,
                value: input.satoshis,
                script: Script.fromPubkeyhash(ring.getKeyHash())
            }));
            return ring;
        });

        outputs.forEach(output => {
            const script = output.script
                ? Script.fromRaw(output.script)
                : Script.fromAddress(Address.fromString(output.address, network));
            mtx.addOutput(script, output.value);
        });

        mtx.sign(rings);
        return mtx.toTX();
    }

    static toHex(tx) {
        return tx.toRaw().toString('hex');
    }

    static txidFromHex(hex) {
        return TX.fromRaw(hex, 'hex').txid();
    }

    // 'YYYY-MM-DD HH:MM' (UTC) of the block containing a transaction returned by
    // the node, or null if it is unconfirmed
    static formatTime(tx) {
        if (tx.height === -1)
            return null;
        return new Date(tx.time * 1000).toISOString().slice(0, 16).replace('T', ' ');
    }

    // Data pushed by an OP_RETURN script, as an array of Buffers
    static parseOpReturn(hex) {
        const raw = Buffer.from(hex, 'hex');
        if (raw[0] !== 0x6a)
            throw new Error('Not an OP_RETURN');
        const data = Script.fromRaw(raw).code.slice(1).map(op => op.toPush());
        if (!data.length || data.includes(null))
            throw new Error('OP_RETURN contains no data or is malformed');
        return data;
    }
}

module.exports = Ecash;
