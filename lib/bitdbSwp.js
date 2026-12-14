const Ecash = require('./ecash');
const utils = require('./utils');

const SWP_LOKAD_ID = '53575000';
const PAGE_SIZE = 100; // most transactions a node returns per request

const hex = buf => buf.toString('hex');
const utf8 = buf => buf.toString('utf8');
const int = buf => parseInt(buf.toString('hex'), 16);
const bool = buf => int(buf) === 1;

// Fields after the lokad id, message class and message type
const SIGNALS = {
    // Signal / Exchange
    1: ([tokenId, buyOrSell, rate, reserves, exactUtxoTxId, exactUtxoIndex, minSatsToExchange]) => ({
        tokenId: hex(tokenId),
        buyOrSell: utf8(buyOrSell),
        rate: int(rate),
        reserves: bool(reserves),
        exactUtxoTxId: hex(exactUtxoTxId),
        exactUtxoIndex: int(exactUtxoIndex),
        minSatsToExchange: int(minSatsToExchange)
    }),
    // Signal / Escrow
    2: ([oracleBfp, compilerId, compilerVersion, contractPartyIndex, pubKey, exactUtxoTxId, exactUtxoIndex, terms, appendedScriptPubKey, appendedSats]) => ({
        oracleBfp: 'bitcoinfile:' + hex(oracleBfp),
        compilerId: utf8(compilerId),
        compilerVersion: utf8(compilerVersion),
        contractPartyIndex: int(contractPartyIndex),
        pubKey: hex(pubKey),
        exactUtxoTxId: hex(exactUtxoTxId),
        exactUtxoIndex: int(exactUtxoIndex),
        terms: hex(terms),
        appendedScriptPubKey: hex(appendedScriptPubKey),
        appendedSats: int(appendedSats)
    }),
    // Signal / Crowdfund
    3: ([campaignUri, outputs]) => ({
        campaignUri: utf8(campaignUri),
        outputs: utils.outputsBufferToArray(outputs)
    })
};

const payment = ([totalChunks, signalId]) => ({
    signalId: hex(signalId),
    totalChunks: int(totalChunks)
});

const PAYMENTS = {
    // Payment / Exchange
    1: payment,
    // Payment / Escrow
    2: fields => ({ ...payment(fields), p2shScriptPubKey: hex(fields[2]) }),
    // Payment / Crowdfund
    3: payment
};

module.exports = class BfpBitdb {

    constructor(client) {
        this.client = client;
    }

    // Finds one signal by its txid, or the signals sent to an address
    // (optionally only those for a token or oracle id)
    async getSignalMetadata(msgType, txid=null, tokenOrOracleId=null, address=null) {
        const metadata = await this.getMetadata(1, msgType, SIGNALS[msgType], txid, address,
            fields => !tokenOrOracleId || hex(fields[0]) === tokenOrOracleId);
        return txid ? metadata[0] : metadata;
    }

    // Finds one payment by its txid, or the payments sent to an address
    // (optionally only those for a signal). With only a signal, looks at the
    // address the signal was sent to, which is where payments for it go.
    async getPaymentMetadata(msgType, txid=null, signalId=null, address=null) {
        if(signalId)
            signalId = signalId.replace('swap:', '');
        if(!txid && !address && signalId) {
            const signal = await this.client.getTX(signalId);
            if(!signal)
                throw new Error('Signal not found');
            address = signal.outputs[1].address;
        }
        const metadata = await this.getMetadata(2, msgType, PAYMENTS[msgType], txid, address,
            fields => !signalId || hex(fields[1]) === signalId);
        return txid ? metadata[0] : metadata;
    }

    async getMetadata(msgClass, msgType, parse, txid, address, filter) {
        let txs;
        if(txid) {
            const tx = await this.client.getTX(txid.replace('swap:', ''));
            txs = tx ? [tx] : [];
        } else if(address) {
            txs = await this.getAddressTxs(address);
        } else {
            // Unlike BitDB, a node cannot search the OP_RETURN data of the whole chain
            throw new Error('A txid or an address is required');
        }

        const list = [];
        for(const tx of txs) {
            try {
                const data = Ecash.parseOpReturn(tx.outputs[0].script);
                if(data.length < 4
                    || hex(data[0]) !== SWP_LOKAD_ID
                    || int(data[1]) !== msgClass
                    || int(data[2]) !== msgType)
                    continue;
                const fields = data.slice(3);
                if(!filter(fields))
                    continue;
                list.push({
                    timestamp: Ecash.formatTime(tx) || 'unconfirmed',
                    ...parse(fields),
                    URI: 'swap:' + tx.hash
                });
            } catch(e) {
                continue; // not an OP_RETURN, or fields are missing
            }
        }

        if(list.length === 0)
            throw new Error('File not found');
        return list;
    }

    // Transactions with an output to an address
    async getAddressTxs(address) {
        const txs = [];
        let page;
        do {
            const query = { limit: PAGE_SIZE };
            if(page)
                query.after = page[page.length - 1].hash;
            page = await this.client.get('/tx/address/' + address, query);
            txs.push(...page);
        } while(page.length === PAGE_SIZE);
        // The address may have been given without its prefix
        const hash = str => str.split(':').pop();
        return txs.filter(tx => tx.outputs.some(output => output.address && hash(output.address) === hash(address)));
    }
}
