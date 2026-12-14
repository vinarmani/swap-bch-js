// The escrow contracts of jeton-lib (https://github.com/jeton-tech/jeton-lib), built with bcash.
// They make the same scripts, so "jeton" remains their compiler id.
const Script = require('bcash/lib/script/script');
const ScriptNum = require('bcash/lib/script/scriptnum');
const Address = require('bcash/lib/primitives/address');
const hash160 = require('bcrypto/lib/hash160');
const sha256 = require('bcrypto/lib/sha256');
const secp256k1 = require('bcrypto/lib/secp256k1');

// Builds a script from names of opcodes and Buffers to push
function build(items) {
    const script = new Script();
    for (const item of items) {
        if (Buffer.isBuffer(item))
            script.pushData(item);
        else
            script.pushSym(item);
    }
    return script.compile();
}

// Pays the party whose message the referee signs.
// parties: [{ message, pubKeyHash }] (keys and hashes are hex strings)
const escrow = {
    build({ refereePubKey, parties }) {
        const items = [];
        parties.forEach(({ message, pubKeyHash }, i) => {
            if (i > 0)
                items.push('OP_ELSE');
            message = Buffer.from(message);
            items.push('OP_DUP', message, 'OP_EQUAL', 'OP_IF',
                'OP_DROP', message, Buffer.from(refereePubKey, 'hex'), 'OP_CHECKDATASIGVERIFY',
                'OP_DUP', 'OP_HASH160', Buffer.from(pubKeyHash, 'hex'));
        });
        parties.forEach(() => items.push('OP_ENDIF'));
        return build([...items, 'OP_EQUALVERIFY', 'OP_CHECKSIG']);
    },

    parse(script) {
        const { code } = script;
        const result = { refereePubKey: null, parties: [] };
        code.forEach((op, i) => {
            if (op.toSymbol() !== 'OP_IF')
                return;
            result.refereePubKey = code[i + 3].toData().toString('hex');
            result.parties.push({
                message: code[i + 2].toData().toString(),
                pubKeyHash: code[i + 7].toData().toString('hex')
            });
        });
        return result;
    }
};

// Pays one party if the value in the oracle's message is greater than the
// threshold, and the other if it is less than or equal to it.
// parties: { gt: { pubKeyHash }, lte: { pubKeyHash } }
const threshold = {
    build({ oraclePubKey, threshold, parties }) {
        return build([
            // Split the message into block height and value, and check the height
            'OP_DUP', 'OP_3', 'OP_SPLIT', 'OP_SWAP', 'OP_CHECKLOCKTIMEVERIFY', 'OP_DROP',
            ScriptNum.fromNumber(threshold).encode(), 'OP_LESSTHANOREQUAL',
            'OP_3', 'OP_PICK', 'OP_HASH160', 'OP_SWAP',
            'OP_IF', Buffer.from(parties.lte.pubKeyHash, 'hex'), 'OP_EQUALVERIFY',
            'OP_ELSE', Buffer.from(parties.gt.pubKeyHash, 'hex'), 'OP_EQUALVERIFY',
            'OP_ENDIF',
            Buffer.from(oraclePubKey, 'hex'), 'OP_CHECKDATASIGVERIFY', 'OP_CHECKSIG'
        ]);
    },

    parse({ code }) {
        return {
            oraclePubKey: code[19].toData().toString('hex'),
            threshold: ScriptNum.decode(code[6].toData()).toNumber(),
            parties: {
                gt: { pubKeyHash: code[16].toData().toString('hex') },
                lte: { pubKeyHash: code[13].toData().toString('hex') }
            }
        };
    },

    // Same format as the CashScript price oracle
    message(blockHeight, value) {
        return Buffer.concat([blockHeight, value].map(number => ScriptNum.fromNumber(number).encode()));
    }
};

// The output script paying to a contract
const toP2sh = script => Script.fromScripthash(hash160.digest(script.toRaw()));

// Signature of a message for OP_CHECKDATASIG
const signMessage = (message, key) => secp256k1.signDER(sha256.digest(Buffer.from(message)), key.getPrivateKey());

// Unlocks input number i of a transaction, which spends a contract
function spend(mtx, i, script, satoshis, key, message, messageSig) {
    const sig = mtx.signature(i, script, satoshis, key.getPrivateKey(), Script.hashType.ALL | Script.hashType.SIGHASH_FORKID);
    mtx.inputs[i].script = Script.fromItems([
        sig, key.getPublicKey(), messageSig, Buffer.from(message), script.toRaw()
    ]);
}

module.exports = {
    escrow, threshold, toP2sh, toAddress: script => Address.fromScript(toP2sh(script)).toString('main'),
    signMessage, spend, fromRaw: raw => Script.fromRaw(raw)
};
