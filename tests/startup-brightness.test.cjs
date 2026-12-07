const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const source = fs.readFileSync(require.resolve("../src/electron.js"), "utf8")
const initialize = source.slice(source.indexOf("async function initializeMonitorBrightness("),
    source.indexOf('app.on("window-all-closed"'))

function createStartup(restore) {
    let finishScan
    let restores = 0
    const context = vm.createContext({
        settings: { brightnessAtStartup: restore }, isRefreshing: true,
        isStartupGracePeriod: false, hasRecentlyInteracted: false,
        monitorControlWrites: new Map(), Date: { now: () => 100 },
        console: { log() {} }, setTimeout() {}, hasEnabledLinkedFeatures: () => false,
        refreshMonitors: () => new Promise(resolve => { finishScan = resolve }),
        setKnownBrightness: () => { restores++ }
    })
    vm.runInContext(initialize, context)
    return { context, finish: () => finishScan(), restores: () => restores }
}

test("startup reads current brightness without applying a profile when restore is off", async () => {
    const startup = createStartup(false)
    const running = startup.context.initializeMonitorBrightness()
    assert.equal(startup.context.isStartupGracePeriod, true)
    startup.finish()
    await running
    assert.equal(startup.restores(), 0)
})

test("explicit startup restore remains supported", async () => {
    const startup = createStartup(true)
    const running = startup.context.initializeMonitorBrightness()
    startup.finish()
    await running
    assert.equal(startup.restores(), 1)
})

test("a write during a slow startup is preserved after the interaction timer expires", async () => {
    const startup = createStartup(true)
    const running = startup.context.initializeMonitorBrightness()
    startup.context.monitorControlWrites.set("display::brightness", 101)
    startup.context.hasRecentlyInteracted = false
    startup.finish()
    await running
    assert.equal(startup.restores(), 0)
})

test("Fast inventory unlocks brightness without waiting for optional capabilities", async () => {
    const locks = []
    const context = vm.createContext({
        console: { log() {} }, isWindowsUserIdle: false, monitorsThreadReady: true,
        pausedMonitorUpdates: false, activeCapabilitiesEnrichmentPromise: false,
        queuedRefreshPromise: false, isRefreshing: false, monitors: {},
        lastEagerUpdate: 0, monitorRefreshGeneration: 0, shouldShowPanel: false,
        setIsRefreshing: (refreshing, lock) => locks.push(!!(refreshing && lock)),
        refreshMonitorsJob: async () => ({ monitors: {}, canEnrichCapabilities: true }),
        commitRefreshedMonitors() {}, flushQueuedMonitorCommands() {},
        queueCapabilitiesEnrichment: () => new Promise(() => {})
    })
    vm.runInContext(source.slice(source.indexOf("async function refreshMonitors("),
        source.indexOf("let pausedMonitorUpdates =")), context)
    await context.refreshMonitors(true, true)
    assert.deepEqual(locks, [true, false])
})

for (const name of ["handleMonitorChange", "handleMetricsChange"]) {
    test(`${name} does not write scan fallback values during startup`, async () => {
        let writes = 0
        const timers = []
        const context = vm.createContext({
            console: { log() {} }, settings: {}, skipFirstMonChange: true,
            resumeRecoveryInProgress: false, isStartupGracePeriod: true,
            handleChangeTimeout1: false, handleChangeTimeout2: false,
            setTimeout: callback => { timers.push(callback); return timers.length },
            clearTimeout() {}, blockBadDisplays: () => ({ release() {} }),
            refreshMonitors: async () => {}, hasEnabledLinkedFeatures: () => false,
            setKnownBrightness: () => { writes++ }, handleBackgroundUpdate() {},
            hasRecentlyInteracted: false
        })
        const end = name === "handleMonitorChange" ? "// Monitor system power/lock state" : 'powerMonitor.on("suspend"'
        vm.runInContext(source.slice(source.indexOf(`function ${name}(`), source.indexOf(end)), context)
        context[name]("test")
        await timers[0]()
        assert.equal(writes, 0)
        context.isStartupGracePeriod = false
        timers.length = 0
        context[name]("test")
        await timers[0]()
        assert.equal(writes, 1)
    })
}
