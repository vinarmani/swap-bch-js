// Runs the end-to-end examples against a node which verifies every transaction
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const contracts = require('../examples/contracts');
const { getKey, getAddress } = require('../examples/common');
const FakeNode = require('./fake-node');
// Made with jeton-lib 1.6.3
const reference = require('./fixtures/bch-reference.json');

describe('contracts are the same as those of jeton-lib', () => {
    for (const name of ['escrow', 'threshold']) {
        test(name, () => {
            const parsed = contracts[name].parse(contracts.fromRaw(Buffer.from(reference[name + 'Script'], 'hex')));
            assert.deepEqual(parsed, reference[name + 'Parsed']);
            assert.equal(contracts[name].build(parsed).toRaw().toString('hex'), reference[name + 'Script']);
        });
    }

    test('threshold message', () => {
        assert.equal(contracts.threshold.message(635885, 24500).toString('hex'), reference.message);
    });
});

describe('examples', { concurrency: true }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
    after(() => fs.rmSync(dir, { recursive: true }));

    const runExample = (name, node) => new Promise(resolve => {
        execFile(process.execPath, [path.join(__dirname, '../examples', name + '.js')], {
            env: { ...process.env, NODE_URL: node.url, E2E_CONFIG: path.join(dir, name + '.json') }
        }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    });

    for (const [name, success] of Object.entries({
        e2e_exchange: 'Final completed exchange tx:',
        e2e_escrow: 'Winnings collected!',
        e2e_threshold: 'Winnings collected!',
        e2e_cf: 'Final, fully funded tx:'
    })) {
        test(name, async () => {
            const node = await new FakeNode().start();
            try {
                // The first run creates the keys and says how much to send
                const first = await runExample(name, node);
                assert.equal(first.code, 1);
                assert.match(first.stderr, /You need at least \d+ satoshis/);

                const config = JSON.parse(fs.readFileSync(path.join(dir, name + '.json')));
                node.fund(config.collectAddress, 40000);
                if (name === 'e2e_exchange') {
                    // 10 tokens with 2 decimals
                    node.fund(getAddress(getKey(config.wifArray[0])), 546, { slp: { tokenId: 'aa'.repeat(32), value: '1000' } });
                }

                const { code, stdout, stderr } = await runExample(name, node);
                assert.equal(code, 0, stderr);
                assert.ok(stdout.includes(success + ' ' + node.broadcasts.at(-1)), stdout.slice(-500));
            } finally {
                await node.stop();
            }
        });
    }
});
