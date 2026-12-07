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

const mainSource = fs.readFileSync(require.resolve("../src/electron.js"), "utf8")
const refreshGate = mainSource.slice(mainSource.indexOf("async function refreshMonitors("),
    mainSource.indexOf("  lastRefreshMonitors = Date.now()")) + "return 'started'\n}"

test("a display recovery refresh survives slider pause and still queues behind active work", async () => {
    const context = vm.createContext({
        isWindowsUserIdle: false, monitorsThreadReady: true, pausedMonitorUpdates: true,
        activeCapabilitiesEnrichmentPromise: false, queuedRefreshPromise: false,
        isRefreshing: false, monitors: "unchanged", console: { log() {} },
        queueRefreshAfterEnrichment: async () => "queued"
    })
    vm.runInContext(refreshGate, context)
    assert.equal(await context.refreshMonitors(false), "unchanged")
    assert.equal(await context.refreshMonitors(true), "started")
    context.isRefreshing = true
    assert.equal(await context.refreshMonitors(true), "queued")
    context.isWindowsUserIdle = true
    assert.equal(await context.refreshMonitors(true), "unchanged")
    context.isWindowsUserIdle = false
    context.monitorsThreadReady = false
    assert.equal(await context.refreshMonitors(true), "unchanged")
})

function createWriteContext() {
    let time = 0
    let refreshes = 0
    const context = vm.createContext({
        Date: { now: () => time }, settings: { disableHighLevel: false },
        console: { log() {} }, classifyDDCError: e => e.message,
        withDDCSentinel: (stage, monitor, operation) => operation(),
        getDDCBlockedKeys: () => ["blocked"],
        ddcci: { _refresh: (method, reuse, highLevel, blocked) => {
            assert.equal(reuse, false)
            assert.deepEqual(Array.from(blocked), ["blocked"])
            refreshes++
        } }
    })
    vm.runInContext(source.slice(source.indexOf("const DDC_WRITE_RECOVERY_INTERVAL_MS"),
        source.indexOf("async function setVCP(")), context)
    return { write: context.writeDDCWithRecovery, refreshes: () => refreshes, advance: () => { time += 2000 } }
}

test("revoked monitor writes recover once and repeated failures are bounded", () => {
    const worker = createWriteContext()
    const error = Object.assign(new Error("Revoked handle"), { win32Code: 0xC026258D })
    let attempts = 0
    const result = worker.write("test", () => {
        if (++attempts === 1) throw error
        return "written"
    })
    assert.equal(result, "written")
    assert.equal(worker.refreshes(), 1)
    assert.throws(() => worker.write("test", () => { throw error }), e => e === error)
    assert.equal(worker.refreshes(), 1)
    worker.advance()
    attempts = 0
    assert.throws(() => worker.write("test", () => { attempts++; throw error }), e => e === error)
    assert.equal(attempts, 2)
    assert.equal(worker.refreshes(), 2)
})

test("unsupported controls do not trigger recovery", () => {
    const worker = createWriteContext()
    const error = Object.assign(new Error("Unsupported"), { win32Code: 0xC0262584 })
    assert.throws(() => worker.write("test", () => { throw error }), e => e === error)
    assert.equal(worker.refreshes(), 0)
})
