const Ecash = require('./ecash');

module.exports = class BfpBitdb {

    constructor(client) {
        this.client = client;
    }

    async getFileMetadata(txid) {

        txid = txid.replace('bitcoinfile:', '');
        txid = txid.replace('bitcoinfiles:', '');

        const tx = await this.client.getTX(txid);
        if(!tx)
            throw new Error('File not found');

        const data = Ecash.parseOpReturn(tx.outputs[0].script);
        if(data.length < 10 || data[0].toString('hex') !== '42465000' || data[1].toString('hex') !== '01')
            throw new Error('File not found');

        // example response:
        // { timestamp: '2018-09-29 21:17', (null if unconfirmed)
        //   chunks: '02',
        //   filename: 'tes158',
        //   fileext: '.json',
        //   size: '017a',
        //   sha256: '018321383bf2672befe28629d1e159af812260268a8aa77bbd4ec27489d65b58',
        //   prev_sha256: '',
        //   ext_uri: '',
        //   URI: 'bitcoinfile:dc76c5bd116fd61713c5b454b393212e33a1b2a8c926dcc40261f955d59b8e90' }
        return {
            timestamp: Ecash.formatTime(tx),
            chunks: data[2].toString('hex'),
            filename: data[3].toString('utf8'),
            fileext: data[4].toString('utf8'),
            size: data[5].toString('hex'),
            sha256: data[6].toString('hex'),
            prev_sha256: data[7].toString('hex'),
            ext_uri: data[8].toString('utf8'),
            URI: 'bitcoinfile:' + txid
        };
    }
}
