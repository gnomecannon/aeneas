import Foundation
#if canImport(UIKit) && !os(watchOS)
import UIKit
#endif

/// Configuration and a small snapshot shared through the app group so widgets, complications and the Watch
/// extension can read the hub and the Next line. The device's own key is not here: it is in the Keychain
/// (`secrets`), shared with the widgets and intents through the same app group.
public final class SharedConfig: @unchecked Sendable {
    /// The app group the apps, widgets and Watch share: `EAAppGroup` in each target's Info.plist, built from
    /// `EA_BUNDLE_PREFIX` in apple/Signing.xcconfig, so a copy built under someone else's team uses its own group. The
    /// fallback (a target whose Info.plist lacks the key, or package tests) is worked out from the bundle id the same
    /// way: `<prefix>.everythingapp.widgets` belongs to `group.<prefix>.everythingapp`.
    public static let appGroup: String = {
        if let g = Bundle.main.object(forInfoDictionaryKey: "EAAppGroup") as? String, g.hasPrefix("group."), !g.contains("$(") { return g }
        return groupFor(bundleId: Bundle.main.bundleIdentifier)
    }()

    /// `group.<prefix>.everythingapp` for any of the app's bundle ids; a neutral name for anything else (tests).
    static func groupFor(bundleId: String?) -> String {
        guard let id = bundleId, let r = id.range(of: ".everythingapp") else { return "group.everythingapp.local" }
        return "group." + id[..<r.upperBound]
    }

    /// The unified logging subsystem: this target's bundle id, so a copy built under another name logs under its own.
    public static let logSubsystem = Bundle.main.bundleIdentifier ?? "everythingapp"

    public static let shared = SharedConfig()

    /// Keychain accounts: this device's key, and on the iPhone the key it keeps for its Watch.
    public static let deviceKeyAccount = "device-key"
    public static let watchKeyAccount = "watch-key"

    let defaults: UserDefaults
    public let usesAppGroup: Bool
    public let secrets: SecretStore

    public init() {
        if let d = UserDefaults(suiteName: SharedConfig.appGroup) {
            defaults = d
            usesAppGroup = true
        } else {
            defaults = .standard
            usesAppGroup = false
        }
        // The app group is the keychain access group (no separate keychain entitlement); a build without the group
        // keeps the key in its own access group.
        let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedConfig.appGroup) != nil ? SharedConfig.appGroup : nil
        secrets = KeychainSecretStore(accessGroup: group)
    }

    /// Isolated config for tests, with an in-memory key store.
    public init(suiteName: String, secrets: SecretStore = InMemorySecretStore()) {
        defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        usesAppGroup = false
        self.secrets = secrets
    }

    private func str(_ k: String) -> String { defaults.string(forKey: k) ?? "" }
    private func set(_ k: String, _ v: String?) { if let v = v, !v.isEmpty { defaults.set(v, forKey: k) } else { defaults.removeObject(forKey: k) } }

    public var hubURL: String { get { str("hubURL") } set { set("hubURL", newValue) } }

    /// This device's own key (Keychain). Empty when there is none or the Keychain cannot be read yet.
    public var deviceKey: String { secrets.read(Self.deviceKeyAccount).value ?? "" }
    /// Stores the key and checks it reads back; false leaves the old one (or the shared key) in use.
    @discardableResult public func storeDeviceKey(_ key: String) -> Bool { secrets.write(Self.deviceKeyAccount, key) }
    public func clearDeviceKey() { secrets.delete(Self.deviceKeyAccount) }

    /// iPhone: the key the Watch's requests go with (the Watch never holds one; the iPhone relays every call).
    public var watchKey: String { secrets.read(Self.watchKeyAccount).value ?? "" }
    @discardableResult public func storeWatchKey(_ key: String) -> Bool { secrets.write(Self.watchKeyAccount, key) }
    public func clearWatchKey() { secrets.delete(Self.watchKeyAccount) }

    /// The hub's shared key from before devices had their own. Kept only until it is traded for this device's key
    /// (`/devices/exchange`), or while the hub is too old to trade it.
    public var legacyToken: String { get { str("token") } set { set("token", newValue) } }

    /// What requests carry: this device's key, else the shared key while it waits to be traded.
    public var credential: String {
        let k = deviceKey
        return k.isEmpty ? legacyToken : k
    }
    public var hasDeviceKey: Bool { !deviceKey.isEmpty }

    /// SHA-256 of the hub's certificate (lowercase hex), from a pairing link's `fp`; https hubs only.
    public var hubPin: String? {
        get { defaults.string(forKey: "hubPin").flatMap(HubPin.normalize) }
        set { set("hubPin", HubPin.normalize(newValue)) }
    }
    /// The hub's own id (`hid` in setup links, `hub_id` from `/link/routes`): one hub is told from another by it,
    /// whatever address it was reached at. Nil for an older hub, or until the hub first says it.
    public var hubId: String? {
        get { HubID.normalize(defaults.string(forKey: "hubId")) }
        set { set("hubId", HubID.normalize(newValue)) }
    }
    /// The hub's last answer to `/link/routes`: its home network addresses and certificate, used from the next start.
    public var linkRoutes: LinkRoutes? {
        get { defaults.data(forKey: "linkRoutes").flatMap { try? JSONCoding.decode(LinkRoutes.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "linkRoutes") } else { defaults.removeObject(forKey: "linkRoutes") } }
    }
    /// The hub answered that this device was removed; Setup says so until it is paired again.
    public var deviceRemoved: Bool { get { defaults.bool(forKey: "deviceRemoved") } set { defaults.set(newValue, forKey: "deviceRemoved") } }
    /// iPhone: the Watch was removed on the hub, so its requests are not relayed until it is paired again.
    public var watchRemoved: Bool { get { defaults.bool(forKey: "watchRemoved") } set { defaults.set(newValue, forKey: "watchRemoved") } }
    /// iPhone: the Watch's device id, as its requests name it.
    public var watchDeviceId: String { get { str("watchDeviceId") } set { set("watchDeviceId", newValue) } }
    /// When to try trading the shared key again after the hub could not do it (offline, or a hub too old).
    public var exchangeRetryAfter: Date? {
        get { defaults.object(forKey: "exchange.retryAfter") as? Date }
        set { defaults.set(newValue, forKey: "exchange.retryAfter") }
    }
    /// Set when this device was just set up: once the modules are known, it offers the permissions they need.
    public var permissionOfferPending: Bool { get { defaults.bool(forKey: "permissions.offerPending") } set { defaults.set(newValue, forKey: "permissions.offerPending") } }

    public var deviceId: String { get { str("deviceId") } set { set("deviceId", newValue) } }
    public var deviceName: String {
        get { let s = str("deviceName"); return s.isEmpty ? SharedConfig.defaultDeviceName : s }
        set { set("deviceName", newValue) }
    }
    public var healthImportEnabled: Bool { get { defaults.bool(forKey: "healthImport") } set { defaults.set(newValue, forKey: "healthImport") } }
    /// This device reads and writes Apple Calendar (Settings, Accounts, From this iPhone, Calendars; since 2026-11-24).
    /// On until switched off, so a device that synced before goes on; the Apple Calendar module (one setting for every
    /// device) is needed too.
    public var appleCalendarHere: Bool {
        get { defaults.object(forKey: "appleCalendar.here") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "appleCalendar.here") }
    }
    /// Apple Calendar is read and written on this device: the module is on (as this hub said) and this device's switch.
    public var appleCalendarOn: Bool { moduleSaidOn(.appleCalendar) && appleCalendarHere }
    public var lastHealthImport: Date? {
        get { defaults.object(forKey: "lastHealthImport") as? Date }
        set { defaults.set(newValue, forKey: "lastHealthImport") }
    }
    /// Calendars marked as work. nil means the user has not chosen yet (first run preselects).
    public var workCalendarIds: Set<String>? {
        get { (defaults.array(forKey: "workCalendar.ids") as? [String]).map(Set.init) }
        set { if let v = newValue { defaults.set(Array(v).sorted(), forKey: "workCalendar.ids") } else { defaults.removeObject(forKey: "workCalendar.ids") } }
    }
    public var lastCalendarImport: Date? {
        get { defaults.object(forKey: "workCalendar.lastImport") as? Date }
        set { defaults.set(newValue, forKey: "workCalendar.lastImport") }
    }
    /// Occurrences currently imported (live in the window).
    public var lastCalendarImportCount: Int {
        get { defaults.integer(forKey: "workCalendar.lastCount") }
        set { defaults.set(newValue, forKey: "workCalendar.lastCount") }
    }
    public var isConfigured: Bool { sampleMode || (!hubURL.isEmpty && !credential.isEmpty) }
    /// Sample mode (SampleHub.swift): the app shows a made-up month with no hub. Pairing a hub ends it.
    public var sampleMode: Bool { get { defaults.bool(forKey: "sampleMode") } set { defaults.set(newValue, forKey: "sampleMode") } }

    /// The last feel setting from the hub, so taps sound right offline.
    public var feel: FeelSettings? {
        get { defaults.data(forKey: "feel.cache").flatMap { try? JSONCoding.decode(FeelSettings.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "feel.cache") } else { defaults.removeObject(forKey: "feel.cache") } }
    }
    /// The last sources setting from the hub (which Reminders lists are on, which calendars are work, the Contacts
    /// device), so the next launch, widgets and the Watch hide the same tasks before the network answers. Nil from a hub
    /// before 1.0.18 or before it first answered.
    public var sources: SourcesSetting? {
        get { defaults.data(forKey: "sources.cache").flatMap { try? JSONCoding.decode(SourcesSetting.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "sources.cache") } else { defaults.removeObject(forKey: "sources.cache") } }
    }
    /// The last module switches from the hub, so the next launch, widgets and the Watch hide the same things before the network answers.
    public var modules: [ModuleInfo]? {
        get { defaults.data(forKey: "modules.cache").flatMap { try? JSONCoding.decode([ModuleInfo].self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "modules.cache") } else { defaults.removeObject(forKey: "modules.cache") } }
    }
    /// Never fetched counts as on: screens do not vanish before the hub first answers.
    public func moduleOn(_ m: AppModule) -> Bool { (modules ?? []).isOn(m) }
    /// For what copies the person's own data into the hub (Calendar, Reminders, Contacts): on only once this hub
    /// said so. Counted as on before the list came, a phone paired to a hub with those modules off copied its
    /// calendar and reminders into it in the first seconds after pairing.
    public func moduleSaidOn(_ m: AppModule) -> Bool { modules?.first { $0.id == m.rawValue }?.on ?? false }
    /// The hub keeps the owner's calendars in step itself (Calendar accounts on and a calendar chosen there): this
    /// device then leaves personal events to it and copies none into Apple Calendar, or the same event is made twice.
    public var hubKeepsCalendars: Bool { Self.hubKeepsCalendars(modules) }
    public static func hubKeepsCalendars(_ modules: [ModuleInfo]?) -> Bool {
        guard let m = modules?.first(where: { $0.id == AppModule.calendars.rawValue }) else { return false }
        return m.on && m.active == true
    }
    /// The last alert switches from the hub (since 2026-11-20), kept beside the module switches so the alerts this
    /// device plans itself obey them with no network, on the Watch too. Nil until the hub sends some: an older hub
    /// never does.
    public var alerts: [AlertInfo]? {
        get { defaults.data(forKey: "alerts.cache").flatMap { try? JSONCoding.decode([AlertInfo].self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "alerts.cache") } else { defaults.removeObject(forKey: "alerts.cache") } }
    }
    /// Whether alerts of one kind are wanted. Never fetched, an older hub, or a kind the hub does not list: on.
    public func alertOn(_ kind: String) -> Bool { (alerts ?? []).isOn(kind) }
    public func alertOn(_ kind: AlertKind) -> Bool { alertOn(kind.rawValue) }
    /// Whether this device may plan or show a notification of one kind: Reminder alerts on (Settings, Modules), which
    /// every notification of this device needs, and the kind's own switch on (Settings, Notifications).
    public func notifies(_ kind: String) -> Bool { moduleOn(.notifications) && alertOn(kind) }
    public func notifies(_ kind: AlertKind) -> Bool { notifies(kind.rawValue) }
    /// The last switches for tasks also in Apple Reminders from the hub (since 1.0.19), kept so this device's planned
    /// alerts and its Reminders sync obey them with no network, on the Watch too. Nil from an older hub: both on.
    public var appleReminderAlerts: AppleReminderAlerts? {
        get { defaults.data(forKey: "alerts.appleReminders").flatMap { try? JSONCoding.decode(AppleReminderAlerts.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "alerts.appleReminders") } else { defaults.removeObject(forKey: "alerts.appleReminders") } }
    }
    /// Whether this device writes alarms on Apple Reminders items (Alert from Apple Reminders, once it takes effect).
    public var writesReminderAlarms: Bool { appleReminderAlerts?.apple_alarms ?? true }
    /// Feel changes made while the hub could not be reached, sent before the next fetch.
    public var feelPending: [String: JSONValue] {
        get { defaults.data(forKey: "feel.pending").flatMap { try? JSONCoding.decode([String: JSONValue].self, from: $0) } ?? [:] }
        set { if !newValue.isEmpty, let d = try? JSONCoding.data(newValue) { defaults.set(d, forKey: "feel.pending") } else { defaults.removeObject(forKey: "feel.pending") } }
    }

    // Snapshot for widgets and complications. The `now.*` keys hold the task you started (since 2026-11-25; the Now
    // task before), which the widget's Done finishes.
    public var nowTaskId: String? { get { defaults.string(forKey: "now.id") } set { set("now.id", newValue) } }
    /// Done taps on the widgets that the hub has not taken: one it cannot reach itself (a Direct link hub: widgets
    /// carry no iroh), one out of reach at the time, or a send cut short. One "<task id>|<time>" line each, oldest
    /// first. The app's next sync makes each a queued edit, sent with the rest until the hub takes it.
    public var pendingWidgetDones: [WidgetDone] {
        (defaults.string(forKey: "now.donePending") ?? "").split(separator: "\n").compactMap { WidgetDone(line: String($0)) }
    }
    /// One per task: a second tap on the same task keeps the newer one.
    public func addPendingWidgetDone(_ done: WidgetDone) {
        let kept = pendingWidgetDones.filter { $0.taskId != done.taskId }
        set("now.donePending", (kept + [done]).map(\.line).joined(separator: "\n"))
    }
    public func removePendingWidgetDones(_ taken: [WidgetDone]) {
        set("now.donePending", pendingWidgetDones.filter { !taken.contains($0) }.map(\.line).joined(separator: "\n"))
    }
    public var nowTaskTitle: String? { get { defaults.string(forKey: "now.title") } set { set("now.title", newValue) } }
    /// The started task's repeat, reminder time and deadline ("repeat|remind_at|due", empty parts when it has none), so
    /// the widget's Done moves a repeating task to its next time as every other Done does, instead of ending it.
    public var nowTaskTiming: String? { get { defaults.string(forKey: "now.timing") } set { set("now.timing", newValue) } }
    /// The Next line's plan for today (NextLine.swift): the widgets and complications draw the line from it at each
    /// moment of their timelines.
    public var nextLinePlan: NextLinePlan? {
        get { defaults.data(forKey: "nextLine.plan").flatMap(NextLinePlan.init(data:)) }
        set { if let d = newValue?.data { defaults.set(d, forKey: "nextLine.plan") } else { defaults.removeObject(forKey: "nextLine.plan") } }
    }
    /// The next timed event or open reminder today, for the Watch complication.
    public var nextUpTitle: String? { get { defaults.string(forKey: "nextUp.title") } set { set("nextUp.title", newValue) } }
    public var nextUpAt: Date? {
        get { defaults.object(forKey: "nextUp.at") as? Date }
        set { defaults.set(newValue, forKey: "nextUp.at") }
    }
    public var unprocessedCount: Int { get { defaults.integer(forKey: "captures.unprocessed") } set { defaults.set(newValue, forKey: "captures.unprocessed") } }
    public var currentActivity: String? { get { defaults.string(forKey: "activity.name") } set { set("activity.name", newValue) } }
    public var currentActivityStart: Date? {
        get { defaults.object(forKey: "activity.start") as? Date }
        set { defaults.set(newValue, forKey: "activity.start") }
    }
    public var snapshotUpdated: Date? {
        get { defaults.object(forKey: "snapshot.updated") as? Date }
        set { defaults.set(newValue, forKey: "snapshot.updated") }
    }
    /// What the Today and Word of the day widgets draw (TodayWidget.swift): today's events, To do and today's word.
    public var todaySnapshot: TodayWidgetSnapshot? {
        get { defaults.data(forKey: "today.snapshot").flatMap { try? JSONCoding.decode(TodayWidgetSnapshot.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "today.snapshot") } else { defaults.removeObject(forKey: "today.snapshot") } }
    }
    /// The last Apple Weather reading a Today widget made, shared by every Today widget (WidgetWeather).
    public var widgetWeather: WidgetWeather? {
        get { defaults.data(forKey: "widget.weather").flatMap { try? JSONCoding.decode(WidgetWeather.self, from: $0) } }
        set { if let v = newValue, let d = try? JSONCoding.data(v) { defaults.set(d, forKey: "widget.weather") } else { defaults.removeObject(forKey: "widget.weather") } }
    }
    /// Why the last Today widget weather reading failed ("location: ..." or "weather: ..."), nil once one comes: what
    /// Widgets in Settings says under the weather switch, so a widget that shows no weather can be told why.
    public var widgetWeatherTrouble: String? { get { defaults.string(forKey: "widget.weatherTrouble") } set { set("widget.weatherTrouble", newValue) } }
    /// The owner's kinds of words as the hub last said (`GET` or `PUT /words/settings`), so today's word is the one from
    /// them; nil until read.
    public var wordKinds: String? { get { defaults.string(forKey: "words.kinds") } set { set("words.kinds", newValue) } }

    /// Database location inside the app group container when available.
    public var storeURL: URL {
        let base: URL
        if usesAppGroup, let c = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedConfig.appGroup) {
            base = c
        } else {
            base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        }
        return base.appendingPathComponent("EverythingApp", isDirectory: true).appendingPathComponent("store.sqlite")
    }

    public static var defaultDeviceName: String {
        #if os(watchOS)
        return "Apple Watch"
        #elseif os(macOS)
        return Host.current().localizedName ?? "Mac"
        #else
        // Never ProcessInfo.hostName here: it does a blocking reverse DNS lookup on iOS.
        return UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        #endif
    }
}

/// A Done tap on a widget: the task (the task you started on the Now and next widget, any task of To do on the Today
/// widget), when it was tapped (the edit's stamp), and the task's repeat, reminder time and deadline as the snapshot had
/// them (`SharedConfig.nowTaskTiming`, or the Today snapshot's `TodayWidgetSnapshot.Task.timing`).
public struct WidgetDone: Equatable, Sendable {
    public var taskId: String
    public var at: String
    public var timing: String
    public init(taskId: String, at: String, timing: String = "") { self.taskId = taskId; self.at = at; self.timing = timing }

    init?(line: String) {
        let parts = line.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        taskId = parts[0]
        at = parts[1]
        timing = parts.count == 3 ? parts[2].replacingOccurrences(of: ";", with: "|") : ""
    }
    var line: String { "\(taskId)|\(at)|\(timing.replacingOccurrences(of: "|", with: ";"))" }

    /// "repeat|remind_at|due" of a task, each part empty when it has none.
    public static func timing(of task: Entity) -> String {
        [task.str("repeat"), task.str("remind_at"), task.str("due")].joined(separator: "|")
    }

    /// The edit for the tap, made the way every Done is (`ReminderMath.completeTask`): a repeating task moves to its next
    /// time and stays open; any other is done. With the task itself (the app holds it) its current values count;
    /// otherwise the widget's snapshot of them.
    public func patch(task: Entity? = nil) -> Patch {
        let when = ISO.date(at) ?? Date()
        let e = task ?? {
            let p = timing.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
            var f: [String: JSONValue] = [:]
            for (i, k) in ["repeat", "remind_at", "due"].enumerated() where i < p.count && !p[i].isEmpty { f[k] = .string(p[i]) }
            return Entity(id: taskId, kind: .task, fields: f)
        }()
        return Patch(id: taskId, kind: .task, ts: at, fields: ReminderMath.completeTask(e, now: when))
    }
}
