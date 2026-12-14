const Ecash = require('./ecash');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class BfpNetwork {
    constructor(network = 'mainnet', nodeUrl=null) {
        this.networkstring = network;
        this.client = Ecash.createClient(nodeUrl);
        this.stopPayMonitor = false;
        this.isMonitoringPayment = false;
    }

    async getLastUtxoWithRetry(address, retries = 40) {
		let result;
        let count = 0;
		while(result == undefined){
            result = await this.getLastUtxo(address)
			count++;
			if(count > retries)
				throw new Error("Could not get UTXOs from the node");
			await sleep(250);
		}
		return result;
    }

    async getTransaction(txid) {
        const tx = await this.client.getTX(txid);
        if(!tx)
            throw new Error("Transaction not found: " + txid);
        return tx;
    }

    async getTransactionDetailsWithRetry(txid, retries = 40){
        let result;
        let count = 0;
        while(!result){
            result = await this.client.getTX(txid);
            count++;
            if(count > retries)
                throw new Error("Could not get transaction details from the node");

            await sleep(250);
        }
        return result; 
    }

    // Takes a transaction as returned by the node
    async isSwapTx(txDetails) {
        // Starts with OP_RETURN and the lokad id of SWaP or BFP
        return /^6a04(535750|424650)00/.test(txDetails.outputs[0].script);
    }

    // Most recent UTXO which does not hold SLP tokens (spending those as XEC would burn them)
    async getLastUtxo(address) {
        let res = await this.getUtxos(address)
        return res.filter(utxo => !utxo.slp)[0];
    }

    // All UTXOs of an address or an array of them, most recent first for each address.
    // Those holding SLP tokens have an slp property.
    async getUtxos(address, excludeSwap = false) {
        // If array of addresses, loop through and put all Utxos into a single array
        if(Array.isArray(address)) {
            let utxos = []
            for (let i =0; i < address.length; i++) {
                let utxosForAddr = await this.getUtxos(address[i], excludeSwap)
                utxos = utxos.concat(utxosForAddr)
            }
            return utxos
        }
        Ecash.checkAddress(address, this.networkstring);
        const coins = await this.client.getCoinsByAddress(address, true);
        const { chain } = await this.client.getInfo();
        // Unconfirmed coins have a height of -1
        const age = coin => coin.height === -1 ? Infinity : coin.height;
        const utxos = coins
            .sort((a, b) => age(a) === age(b) ? 0 : age(b) - age(a))
            .map(coin => ({
                txid: coin.hash,
                vout: coin.index,
                satoshis: coin.value,
                height: coin.height,
                confirmations: coin.height === -1 ? 0 : chain.height - coin.height + 1,
                ...(coin.slp && { slp: coin.slp })
            }));
        if (!excludeSwap)
            return utxos
        let filteredUtxos = []
        for (const utxo of utxos) {
            let txDetails = await this.getTransaction(utxo.txid)
            if(!await this.isSwapTx(txDetails))
                filteredUtxos.push(utxo)
        }
        return filteredUtxos
    }

    async sendTx(hex, log=true) {
        // The node rejects an invalid transaction with an error
        await this.client.broadcast(hex);
        let res = Ecash.txidFromHex(hex);
        if(log)
            console.log('sendTx() res: ', res);
        return res;
    }

    async sendTxWithRetry(hex, retries = 40) {
        let res;
        let count = 0;
        while(res === undefined || res.length != 64) {
            res = await this.sendTx(hex);
            count++;
            if(count > retries)
                break;
            await sleep(250);
        }

        if(res.length != 64)
            throw new Error("Node network error");
        
        return res;
    }

    async monitorForPayment(paymentAddress, fee, onPaymentCB) {
        if(this.isMonitoringPayment || this.stopPayMonitor)
            return;

        this.isMonitoringPayment = true;

        Ecash.checkAddress(paymentAddress, this.networkstring);

        while (true) {
            try {
                var utxo = await this.getLastUtxo(paymentAddress);
                if (utxo && utxo && utxo.satoshis >= fee && utxo.confirmations === 0) {
                    break;
                }
            } catch (ex) {
                console.log('monitorForPayment() error: ', ex);
            }

            if(this.stopPayMonitor) {
                this.isMonitoringPayment = false;
                return;
            }

            await sleep(2000);
        }

        this.isMonitoringPayment = false;
        onPaymentCB(utxo);
    }
}

module.exports = BfpNetwork;