const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const source = fs.readFileSync(require.resolve("../src/Monitors.js"), "utf8")

test("failed scans preserve valid brightness, including zero, without inventing 50", () => {
    const context = vm.createContext({})
    vm.runInContext(source.slice(source.indexOf("function selectDDCBrightnessReading("),
        source.indexOf("async function setBrightness(")), context)
    const select = options => {
        const value = context.selectDDCBrightnessReading(options)
        return value ? Array.from(value) : value
    }
    assert.deepEqual(select({ reading: false, previous: [21, 100], feature: [50, 100] }), [21, 100])
    assert.deepEqual(select({ reading: false, feature: [0, 255] }), [0, 255])
    assert.deepEqual(select({ reading: [60, 100], previous: [21, 100] }), [60, 100])
    assert.equal(select({ reading: false }), false)
    assert.equal(select({ reading: [NaN, 100], previous: [50, 0] }), false)
})

function createWriter(readings) {
    let writes = 0
    let refreshes = 0
    const monitor = { id: "test", hwid: ["DISPLAY", "TEST", "1"], type: "ddcci",
        highLevelSupported: { brightness: true }, brightness: 21, brightnessRaw: 21,
        brightnessMax: 100, brightnessValues: [21, 100], brightnessType: 16 }
    const context = vm.createContext({
        monitors: { test: monitor }, settings: {}, ddcBrightnessVCPs: {},
        console: { log() {} }, wait: async () => {},
        setHighLevelBrightness: async () => { writes++ },
        checkVCP: async (path, code, skipCacheWrite, useCachedOnError) => {
            assert.equal(useCachedOnError, false)
            return readings.shift()
        },
        withDDCSentinel: (stage, monitor, operation) => operation(),
        getDDCBlockedKeys: () => ["blocked"],
        ddcci: { _refresh: (method, reuse, highLevel, blocked) => {
            assert.equal(reuse, false)
            assert.deepEqual(Array.from(blocked), ["blocked"])
            refreshes++
        } }
    })
    vm.runInContext(source.slice(source.indexOf("async function setBrightness("),
        source.indexOf("let vcpCache = {}")), context)
    return { write: context.setBrightness, monitor, writes: () => writes, refreshes: () => refreshes }
}

test("a queued write that silently fails is refreshed and verified once", async () => {
    const worker = createWriter([[21, 100], [60, 100]])
    await worker.write(60, "test", true)
    assert.equal(worker.writes(), 2)
    assert.equal(worker.refreshes(), 1)
    assert.equal(worker.monitor.brightnessRaw, 60)
})

test("unconfirmed writes never replace confirmed worker brightness or retry indefinitely", async () => {
    const worker = createWriter([false, [21, 100]])
    assert.equal(await worker.write(60, "test", true), false)
    assert.equal(worker.writes(), 2)
    assert.equal(worker.refreshes(), 1)
    assert.equal(worker.monitor.brightnessRaw, 21)
    assert.equal(worker.monitor.brightnessValues[0], 21)
})

test("ordinary slider writes do not add hardware reads", async () => {
    const worker = createWriter([])
    await worker.write(60, "test")
    assert.equal(worker.writes(), 1)
    assert.equal(worker.refreshes(), 0)
    assert.equal(worker.monitor.brightnessRaw, 60)
})

test("inventory uses the hexadecimal feature key when the direct read fails", async () => {
    const result = {}
    const context = vm.createContext({
        foundMonitors: result, startTime: 0n, ddcciMethod: "fast", coreOnly: false,
        process: { hrtime: { bigint: () => 0n } }, console: { log() {} },
        settings: {}, ddcBrightnessVCPs: {}, monitors: {},
        getFeaturesDDC: async () => ({ one: {
            id: "DISPLAY#TEST#1", hwid: ["DISPLAY", "TEST", "1"],
            ddcciSupported: true, highLevelSupported: { brightness: true },
            features: { "0x10": [21, 100] }
        } }),
        isDDCBlocked: () => false, determineBrightnessVCPCode: async () => 16,
        getHighLevelBrightness: async () => false,
        vcpStr: code => "0x" + Number(code).toString(16).toUpperCase(),
        applyRemap: value => value, normalizeBrightness: value => value,
        updateDisplay: (displays, id, monitor) => { displays[id] = monitor }
    })
    vm.runInContext(source.slice(source.indexOf("function selectDDCBrightnessReading("),
        source.indexOf("async function setBrightness(")), context)
    const block = source.slice(source.indexOf("// DDC/CI Brightness + Features"),
        source.indexOf("// Re-apply Studio Display control"))
    await vm.runInContext("(async () => {" + block + "})()", context)
    assert.equal(result.one.brightnessRaw, 21)
    assert.equal(result.one.brightnessMax, 100)
})
