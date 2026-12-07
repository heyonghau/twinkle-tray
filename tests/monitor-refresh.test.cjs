const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")

const source = fs.readFileSync(require.resolve("../src/Monitors.js"), "utf8")
const scan = source.slice(source.indexOf("getFeaturesDDC ="), source.indexOf("checkMonitorFeatures ="))

function createScanner({ nullHandleFirst = false } = {}) {
    let calls = 0
    const context = vm.createContext({
        console: { log() {} }, setTimeout, clearTimeout,
        settings: { disableHighLevel: false }, monitorReports: {},
        getDDCCI() {}, wait: async () => {},
        getDDCBlockedKeys: () => ["BLOCKED"],
        withDDCSentinel: (stage, monitor, operation) => operation(),
        ddcci: {
            getAllMonitors(method, reuseHandles, highLevel, blocked) {
                calls++
                assert.equal(highLevel, true)
                assert.deepEqual(Array.from(blocked), ["BLOCKED"])
                // The same device can retain an unusable pre-power-cycle handle.
                if (reuseHandles) return [{ deviceKey: "DISPLAY#TEST#1", hlBrightnessSupported: false }]
                if (nullHandleFirst && calls === 1) return [{ handleIsValid: false }]
                return [{ deviceKey: "DISPLAY#TEST#1", handleIsValid: true,
                    hlBrightnessSupported: true, ddcciSupported: true }]
            }
        },
        checkMonitorFeatures: async () => ({ "0x10": [34, 100] })
    })
    vm.runInContext(scan, context)
    return { scan: context.getFeaturesDDC, calls: () => calls }
}

for (const coreOnly of [true, false]) {
    test(`inventory uses fresh monitor handles (${coreOnly ? "initial scan" : "capability enrichment"})`, async () => {
        const scanner = createScanner()
        const result = await scanner.scan("fast", coreOnly)
        assert.equal(result["1"].highLevelSupported.brightness, true)
        assert.equal(scanner.calls(), 1)
    })
}

test("retry after a null handle also acquires a fresh handle", async () => {
    const scanner = createScanner({ nullHandleFirst: true })
    const result = await scanner.scan("fast", true)
    assert.equal(result["1"].highLevelSupported.brightness, true)
    assert.equal(scanner.calls(), 2)
})
