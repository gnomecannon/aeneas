import SwiftUI
import EACore
import EALink

/// Settings: a short list of areas, each with a one-line summary, each opening its own screen.
struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: SyncEngine
    @ObservedObject private var feel = FeelController.shared
    @State private var notifStatus = "Checking"
    @State private var debugPage: SettingsPage?
    /// "People on this machine": its summary on the machine owner's hub, nil elsewhere (the row stays out).
    @State private var machinePeople: String?
    /// Accounts: the linked addresses, once the hub answered.
    @State private var accountsLine: String?
    /// Connections that broke after setup, from the same answer: they mark the Accounts and Connections rows.
    @State private var problems: [ConnectionProblem]?
    @ObservedObject private var helpers = HelpersStore.shared

    var body: some View {
        WideReader { wide in
            if wide { cards } else { list }
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("Settings")
        .pageDestination(item: $debugPage) { $0.view }
        .task { notifStatus = await NotificationSettingsView.statusLabel() }
        // Again once the hub's client is there (a page opened at launch is drawn before it).
        .task(id: engine.client == nil) {
            guard let c = engine.client, let v = try? await withDeadline(15, { try await c.connections() }) else { return }
            accountsLine = Self.accountsSummary(v)
            problems = v.problems
        }
        .task {
            guard let c = engine.client, let l = try? await withDeadline(15, { try await c.hubs() }), l.offered else { return }
            let others = l.hubs.filter { !$0.owner }.count
            machinePeople = !l.available ? "Give someone their own hub here" : others == 0 ? "Only you so far" : "\(others) more besides you"
        }
        .onAppear {
            #if DEBUG
            if let p = SettingsPage.launchArgument("EASettingsPage") {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { debugPage = p }
            }
            #endif
            openAskedPage()
        }
        .onChange(of: model.settingsPage) { _, _ in openAskedPage() }
    }

    /// A page another screen asked for (`AppModel.openSettings`), once.
    private func openAskedPage() {
        guard let p = model.settingsPage else { return }
        model.settingsPage = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { debugPage = p }
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?" }

    private var list: some View {
        List {
            // First, for someone helped by family: it is the page they may be told to open.
            if let summary = helpers.view?.summary {
                SwiftUI.Section { helpersLink(summary, card: false) }
                    .themedRow()
            }
            SwiftUI.Section { mainLinks(card: false) }
                .themedRow()
            SwiftUI.Section { planLinks(card: false) }
                .themedRow()
            SwiftUI.Section { aboutLink(card: false) }
                .themedRow()
        }
    }

    /// A wide window: the same groups one under the other, each a grid of cards, as many across as fit (3 across a
    /// screen of 1040 points, 5 across a 1920 window), in the list's order. A card opens its screen as a row does.
    private var cards: some View {
        WidePage {
            if let summary = helpers.view?.summary {
                CardGrid { helpersLink(summary, card: true) }
            }
            CardGrid { mainLinks(card: true) }
            CardGrid { planLinks(card: true) }
            CardGrid { aboutLink(card: true) }
        }
    }

    @ViewBuilder private func helpersLink(_ summary: String, card: Bool) -> some View {
        SettingsAreaLink(card: card) { HelpersSettingsView() } label: {
            SettingsRow(title: "People who help you", symbol: "person.2.wave.2", summary: summary)
        }
    }

    @ViewBuilder private func mainLinks(card: Bool) -> some View {
        SettingsAreaLink(card: card) { ThemeSettingsView() } label: {
            SettingsRow(title: "Theme", symbol: "paintpalette", summary: themeSummary)
        }
        SettingsAreaLink(card: card) { ConnectionSettingsView() } label: {
            SettingsRow(title: "Connection", symbol: "network", summary: connectionSummary,
                        warning: !engine.rejectedEdits.isEmpty || engine.lastError != nil)
        }
        // A connection that broke takes the row's summary and marks it, as refused edits do on Connection.
        SettingsAreaLink(card: card) { AccountsSettingsView() } label: {
            let broken = ConnectionProblem.rowWarning(problems, fix: .account)
            SettingsRow(title: "Accounts", symbol: "at", summary: broken ?? accountsLine ?? "Mail and calendar accounts", warning: broken != nil)
        }
        SettingsAreaLink(card: card) { ConnectionsSettingsView() } label: {
            let broken = ConnectionProblem.rowWarning(problems, fix: .connections)
            SettingsRow(title: "Connections", symbol: "link", summary: broken ?? connectionsSummary, warning: broken != nil)
        }
        SettingsAreaLink(card: card) { ImportSettingsView() } label: {
            SettingsRow(title: "Bring your data in", symbol: "tray.and.arrow.down", summary: "ChatGPT, Google Takeout, Obsidian and other notes, text")
        }
        SettingsAreaLink(card: card) { ModulesSettingsView() } label: {
            SettingsRow(title: "Modules", symbol: "square.grid.3x3.square", summary: modulesSummary)
        }
        if model.isOn(.homelab) {
            SettingsAreaLink(card: card) { MachinesSettingsPage() } label: {
                SettingsRow(title: "Machines", symbol: "desktopcomputer", summary: machinesSummary)
            }
        }
        if let machinePeople {
            SettingsAreaLink(card: card) { MachinePeopleView() } label: {
                SettingsRow(title: "People on this machine", symbol: "person.2.badge.plus", summary: machinePeople)
            }
        }
        SettingsAreaLink(card: card) { PrivacySettingsView() } label: {
            SettingsRow(title: "Privacy on this device", symbol: "hand.raised", summary: PrivacySettingsView.summary)
        }
        // The permission screen's Not now is not the last word: each permission the modules need, with its next step.
        SettingsAreaLink(card: card) { ReviewPermissionsView() } label: {
            SettingsRow(title: "Review permissions", symbol: "checkmark.shield", summary: "What your modules need on this \(deviceKind)")
        }
        SettingsAreaLink(card: card) { NotificationSettingsView(status: $notifStatus) } label: {
            SettingsRow(title: "Notifications", symbol: "bell.badge", summary: notificationsSummary)
        }
        if model.isOn(.places) {
            SettingsAreaLink(card: card) { PlacesSettingsView() } label: {
                SettingsRow(title: "Places", symbol: "mappin.and.ellipse", summary: PlacesSettingsView.summary(engine))
            }
        }
        if model.isOn(.words) {
            SettingsAreaLink(card: card) { WordSettingsView() } label: {
                SettingsRow(title: Words.Texts.title, symbol: "character.book.closed", summary: WordSettingsView.summary)
            }
        }
        if model.isOn(.images) {
            SettingsAreaLink(card: card) { ImageSettingsView() } label: {
                SettingsRow(title: "Images", symbol: "photo.on.rectangle", summary: ImageSettingsView.summary)
            }
        }
        if model.isOn(.reference) {
            SettingsAreaLink(card: card) { ReferenceSettingsView() } label: {
                ReferenceSettingsRow()
            }
        }
    }

    @ViewBuilder private func planLinks(card: Bool) -> some View {
        NavigationLink(value: Section.planRules) {
            SettingsRow(title: "Planner", symbol: "calendar.badge.clock", summary: plannerSummary).gridCard(if: card)
        }
        .settingsLinkStyle(card: card)
    }

    @ViewBuilder private func aboutLink(card: Bool) -> some View {
        SettingsAreaLink(card: card) { AboutSettingsView() } label: {
            SettingsRow(title: "About", symbol: "info.circle", summary: "\(model.platform.name), version \(Self.version)")
        }
    }

    private var themeSummary: String {
        let s = feel.settings
        return "\(AppTheme.name(s.app_theme, custom: s.app_themes)) colors, \(FeelTheme.name(s.theme, palettes: s.palettes)) taps"
    }

    private var connectionSummary: String {
        let n = engine.rejectedEdits.count
        if n > 0 { return "The hub refused \(n == 1 ? "1 edit" : "\(n) edits")" }
        // Several people's hubs on one machine: say whose this is.
        if let label = engine.hubIdentity?.label { return "\(label), \(engine.statusLabel.lowercased())" }
        return engine.statusLabel
    }

    /// The services whose module is on, in the order the Connections screen shows them (mail and calendar accounts are
    /// in Accounts since 2026-11-24).
    private var connectionsSummary: String {
        let links: [(AppModule, String)] = [(.games, "Steam"), (.films, "Letterboxd"), (.wiki, "Confluence"), (.homelab, "Password manager")]
        return (links.filter { model.isOn($0.0) }.map(\.1) + ["Calendar link"]).joined(separator: ", ")
    }

    /// The linked addresses in a line: the first, and how many more.
    static func accountsSummary(_ c: Connections) -> String {
        let emails = c.internet.map { $0.map(\.email) } ?? ((c.icloud?.accounts ?? []) + (c.google?.accounts ?? [])).map(\.email)
        guard let first = emails.first else { return "No accounts yet" }
        return emails.count == 1 ? first : "\(first) and \(emails.count - 1) more"
    }

    /// The Mac says whether it shows itself in Tech (ThisMacReport).
    private var machinesSummary: String {
        #if os(macOS)
        ThisMacReport.shared.on ? "Add a computer or device; this Mac shows in Tech" : "Add a computer or device, or show this Mac in Tech"
        #else
        "Add a computer or device"
        #endif
    }

    private var modulesSummary: String {
        // Not a module an older hub says is switched elsewhere (Apple Reminders, on hubs of 1.0.17).
        let list = model.modules.listedInModules
        if list.isEmpty { return "Everything on" }
        let on = list.filter(\.on).count
        return on == list.count ? "All \(on) on" : "\(on) of \(list.count) on"
    }

    /// The permission on this device, then how many kinds of alert are switched off, when any is.
    private var notificationsSummary: String {
        let alerts = engine.alerts.shown(with: model.modules)
        let off = alerts.filter { !$0.on }.count
        return off == 0 ? notifStatus : "\(notifStatus), \(off) of \(alerts.count) kinds off"
    }

    private var plannerSummary: String {
        let n = engine.planRules.count
        return n == 0 ? "No plan rules" : "\(n) plan rule\(n == 1 ? "" : "s")"
    }

}

/// The Settings screens that can be opened directly in Debug builds (`-EASettingsPage theme`), and by another screen
/// (`AppModel.openSettings`: `places` from the Mac's small capture windows). `accounts` is Settings,
/// Accounts (`-EAAccount <address>` then opens that account's page), `addAccount` its Add account, `calendar` From this
/// iPhone, Calendars, `appleHealth` From this iPhone, Apple Health (Settings, Accounts on the Mac, which has none).
enum SettingsPage: String, Hashable, Identifiable {
    case theme, connection, connections, accounts, addAccount, notifications, calendar, health, appleHealth, about, appColors, tapEffects, noteSounds, calendarColors, bottomBar, today, todoLists, modules, reference, helpers, permissions, places, words, widgets
    var id: String { rawValue }

    /// A page named by a launch argument, once per launch.
    @MainActor private static var used: Set<String> = []
    @MainActor static func launchArgument(_ key: String) -> SettingsPage? {
        guard !used.contains(key), let p = UserDefaults.standard.string(forKey: key).flatMap(SettingsPage.init(rawValue:)) else { return nil }
        used.insert(key)
        return p
    }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .theme: ThemeSettingsView()
        case .connection: ConnectionSettingsView()
        case .notifications: NotificationSettingsView(status: .constant(""))
        case .calendar: DeviceCalendarsView()
        case .connections: ConnectionsSettingsView()
        case .accounts, .health: AccountsSettingsView()
        case .appleHealth:
            #if os(iOS)
            AppleHealthSettingsView()
            #else
            AccountsSettingsView()
            #endif
        case .addAccount: AddAccountView()
        case .about: AboutSettingsView()
        case .appColors: AppColorsView()
        case .tapEffects: TapEffectsView()
        case .noteSounds: NoteSoundsView()
        case .calendarColors: CalendarColorsView()
        case .bottomBar: BottomBarSettingsView()
        case .today: TodayPartsSettingsView()
        case .todoLists: TodoListsSettingsView()
        case .modules: ModulesSettingsView()
        case .reference: ReferenceSettingsView()
        case .helpers: HelpersSettingsView()
        case .permissions: ReviewPermissionsView()
        case .places: PlacesSettingsView()
        case .words: WordSettingsView()
        case .widgets: WidgetSettingsView()
        }
    }
}

/// One area of Settings, opening its screen: a row of the list, or a card in the wide window's grid.
struct SettingsAreaLink<Destination: View, Label: View>: View {
    var card: Bool
    @ViewBuilder var destination: () -> Destination
    @ViewBuilder var label: () -> Label

    var body: some View {
        PageLink(destination: destination) { label().gridCard(if: card) }
            .settingsLinkStyle(card: card)
    }
}

extension View {
    /// A link drawn as a card has no button look of its own; a list row keeps the list's.
    @ViewBuilder func settingsLinkStyle(card: Bool) -> some View {
        if card { buttonStyle(.plain) } else { self }
    }
}

/// A Settings row: symbol, title, and what is set now.
struct SettingsRow: View {
    var title: String
    var symbol: String
    var summary: String
    var warning = false

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the largest text sizes the symbol goes over the words: in its column of 28 points it ran over the
        // title, and a column that grew with it left the title a few letters a line.
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .foregroundStyle(.tint)
                .frame(width: stacked ? nil : 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(summary).font(.caption).foregroundStyle(warning ? AnyShapeStyle(.dangerText) : AnyShapeStyle(.secondary)).lineLimit(stacked ? 3 : 1)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

// MARK: Connection

/// The hub, this device's key and name, pairing another device, every paired device, sync status, and what the hub
/// refused.
struct ConnectionSettingsView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: SyncEngine
    @State private var deviceName = ""
    @State private var testResult: String?
    @State private var saved = false
    @State private var confirmReset = false
    @State private var linkNow = "Checking"

    /// Who runs a Direct link relay, said plainly (the same words as the hub's Settings).
    static func relayOwner(_ url: String) -> String {
        let host = URL(string: url)?.host ?? url
        return host.hasSuffix(".iroh.link") || host.hasSuffix(".iroh.link.") ? "n0, the makers of iroh (free public relay)" : host
    }

    private func refreshLinkNow() async {
        guard let st = await EALink.state(hubAddress: model.config.hubURL) else { linkNow = "Not a Direct link hub"; return }
        if !st.connected { linkNow = "Not connected (it connects when the app next talks to the hub)"; return }
        let ms = st.rttMs.map { $0 == 0 ? ", under 1 ms" : ", \($0) ms" } ?? ""
        linkNow = st.direct ? "Connected directly\(ms)" : "Connected through the relay\(ms)"
    }

    var body: some View {
        if model.config.sampleMode {
            // Sample mode has no hub, key or devices: only the way to a real one.
            Form { SwiftUI.Section { SampleBanner() } }
        } else {
            connectionForm
        }
    }

    private var connectionForm: some View {
        Form {
            SwiftUI.Section {
                if let id = engine.hubIdentity, let label = id.label {
                    LabeledContent("Paired with") { HubBadge(identity: id, label: label) }
                }
                if let d = DirectHub.parse(model.config.hubURL) {
                    LabeledContent("Reached by", value: "Direct link (iroh)")
                    LabeledContent("Hub key", value: String(d.node.prefix(10)))
                    LabeledContent("Relay", value: Self.relayOwner(d.relay))
                    LabeledContent("Right now", value: linkNow)
                        .task { await refreshLinkNow() }
                } else {
                    LabeledContent("Hub", value: model.config.hubURL)
                }
                LabeledContent("Signed in with", value: model.config.hasDeviceKey ? "This device's own key" : "The hub's shared key")
                if model.config.hubPin != nil { LabeledContent("Certificate", value: "Pinned") }
                LabeledContent("Device name") {
                    TextField("Device name", text: $deviceName)
                        .multilineTextAlignment(.trailing)
                        .onSubmit { rename() }
                }
                HStack {
                    Button("Save name") { rename() }
                        .disabled(deviceName.trimmingCharacters(in: .whitespaces).isEmpty || deviceName == model.config.deviceName)
                    Spacer()
                    if saved { Text("Saved").font(.caption).foregroundStyle(.secondary) }
                }
                HStack {
                    Button("Test connection") { test() }
                    Spacer()
                    if let r = testResult { Text(r).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                }
            } header: {
                Text("Hub")
            } footer: {
                Text(model.config.hasDeviceKey
                     ? "The key is kept in this device's Keychain and never leaves it. To use another hub, remove this device below and pair again."
                     : "This device still uses the key every device shared. It moves to a key of its own once the hub is updated.")
            }
            .themedRow()
            if Tailnet.isTailnetHub(model.config.hubURL) {
                SwiftUI.Section { TailscaleHereView() }.themedRow()
            }
            PairDeviceSection()
            DevicesSection()
            SwiftUI.Section("Sync") {
                LabeledContent("Status", value: engine.statusLabel)
                // How the hub is reached right now: Home network, Direct link or Tailscale.
                if let route = engine.routeLabel { LabeledContent("Route in use", value: route) }
                LabeledContent("Waiting to send", value: engine.outboxCount == 0 ? "Nothing" : "\(engine.outboxCount) changes")
                LabeledContent("Items on this device", value: engine.entities.count.formatted())
                DisclosureGroup("Details") {
                    LabeledContent("Device id", value: model.config.deviceId.isEmpty ? "not registered" : String(model.config.deviceId.prefix(8)))
                    LabeledContent("Sync position", value: String(engine.cursor))
                }
                if let e = engine.lastError { Text(e).font(.caption).foregroundStyle(.dangerText) }
                Button("Sync now") { Task { await engine.sync() } }
            }
            .themedRow()
            if !engine.rejectedEdits.isEmpty {
                SwiftUI.Section {
                    DisclosureGroup("The hub refused \(engine.rejectedEdits.count == 1 ? "1 edit" : "\(engine.rejectedEdits.count) edits")") {
                        ForEach(engine.rejectedEdits.reversed()) { r in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.title.isEmpty ? r.kind : r.title).font(.callout.weight(.semibold))
                                Text("Not kept, because \(RefusedText.reason(r.reason)).").font(.caption).foregroundStyle(.secondary)
                                // What was changed, in words, so it can be typed again.
                                ForEach(RefusedText.values(r.fields), id: \.self) { line in
                                    Text(line).font(.caption2).foregroundStyle(.secondary).lineLimit(3).textSelection(.enabled)
                                }
                            }
                        }
                        Button("Clear") { engine.clearRejected() }
                    }
                    .foregroundStyle(.dangerText)
                } footer: {
                    Text("The hub kept its own copy of these. What you changed is listed so nothing is lost silently.")
                }
                .themedRow()
            }
            SwiftUI.Section {
                Button("Reset local cache", role: .destructive) { confirmReset = true }
            } footer: {
                Text("Clears this device's copy and downloads everything again from the hub.")
            }
            .themedRow()
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("Connection")
        .confirmationDialog("Reset the local cache?", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("Reset", role: .destructive) {
                // The engine resets its cursor and memory too, so the next sync pulls from zero; edits not yet sent are kept.
                Task { await engine.resetLocalCache(); await engine.start() }
            }
        } message: {
            if engine.outboxCount > 0 {
                Text("\(engine.outboxCount) edits have not reached the hub yet. They are kept and sent first.")
            }
        }
        .onAppear {
            deviceName = model.config.deviceName
        }
    }

    private func rename() {
        let n = deviceName
        Task { await engine.rename(n); saved = true }
    }

    /// Reads with this device's key, so a key the hub no longer knows shows here too.
    private func test() {
        testResult = "Testing"
        Task {
            guard let c = engine.client else { testResult = "Not connected"; return }
            do {
                let h = try await withDeadline(15) { try await c.health() }
                await engine.refreshHubIdentity()
                _ = try await withDeadline(15) { try await c.modules() }
                testResult = "OK, version \(h.version ?? "?")"
            } catch { testResult = (error as? HubError)?.errorDescription ?? error.localizedDescription }
        }
    }
}

// MARK: Notifications

/// Settings, Notifications: whether this device may show notifications at all, and each kind of alert switched on or
/// off once for every device (AlertSwitchesSection). A hub from before the switches lists none: only the permission
/// shows, as before.
struct NotificationSettingsView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: SyncEngine
    @Binding var status: String
    @State private var loadError: String?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        // An alert whose module is off is left out: nothing would send it.
        let alerts = engine.alerts.shown(with: model.modules)
        Form {
            if !alerts.isEmpty || loadError != nil {
                SwiftUI.Section {
                    if !alerts.isEmpty {
                        Text("Each kind of alert is switched on or off by itself, for every device. Off stops the alert only: the feature it belongs to goes on working.")
                            .font(.callout).foregroundStyle(.secondary)
                        // Reminder alerts off (Settings, Modules) stops every notification on Apple devices, whatever these say.
                        if !model.isOn(.notifications) {
                            Text("\(remindersModuleTitle) is off in Settings, Modules: this device shows no notifications until it is on again.")
                                .font(.caption).foregroundStyle(.warnText)
                        }
                    }
                    if let loadError { Text(loadError).font(.caption).foregroundStyle(.dangerText) }
                }
                .themedRow()
            }
            SwiftUI.Section {
                LabeledContent("Permission", value: status)
                // The system asks once: after a no only its settings can change it, so a button that asked again did
                // nothing at all.
                if status == "Denied" {
                    PermissionOffNote(permission: .notifications)
                } else if status != "Allowed" {
                    Button("Allow notifications") {
                        Task {
                            _ = await ReminderScheduler.shared.requestPermission()
                            status = await Self.statusLabel()
                            await engine.replanNotifications()
                        }
                    }
                }
            } header: {
                if !alerts.isEmpty { Text("This device") }
            } footer: {
                Text("Reminders reach you only when notifications are allowed.")
            }
            .themedRow()
            if !alerts.isEmpty { AlertSwitchesSection(alerts: alerts) }
            if let apple = engine.appleReminderAlerts, model.isOn(.appleReminders) { AppleReminderAlertsSection(setting: apple) }
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("Notifications")
        .task { status = await Self.statusLabel() }
        // Back from the system's settings: allowed there shows here, and the alerts are planned again.
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task {
                let before = status
                status = await Self.statusLabel()
                if before != status { await engine.replanNotifications() }
            }
        }
        .task { await load() }
        .refreshable { await load() }
    }

    /// The module's own title from the hub ("Reminder alerts"), so the line names what Settings, Modules shows.
    private var remindersModuleTitle: String {
        model.modules.first { $0.id == AppModule.notifications.rawValue }?.title ?? "Reminder alerts"
    }

    /// The switches as the hub has them now, with the modules that decide which of them show. Out of reach keeps
    /// the ones this device last saw and says so.
    private func load() async {
        guard let c = engine.client else { return }
        do {
            let r = try await c.modulesAndAlerts()
            model.applyModules(r.modules)
            await engine.applyAlerts(r.alerts)
            await engine.applyAppleReminderAlerts(r.apple_reminder_alerts)
            loadError = nil
        } catch {
            loadError = "Could not load the alert switches: \((error as? HubError)?.errorDescription ?? error.localizedDescription)"
        }
    }

    static func statusLabel() async -> String {
        switch await ReminderScheduler.shared.authorizationStatus() {
        case .authorized, .provisional, .ephemeral: return "Allowed"
        case .denied: return "Denied"
        default: return "Not asked"
        }
    }
}

// MARK: About

struct AboutSettingsView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Form {
            HubUpdateSection().themedRow()
            SwiftUI.Section {
                LabeledContent("Version", value: "\(SettingsView.version) (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"))")
                LabeledContent("Platform", value: model.platform.name)
                #if DEBUG
                // For whoever builds the app: whether it runs with the app group, and the store's file.
                LabeledContent("App group", value: model.config.usesAppGroup ? "yes" : "no (using standard defaults)")
                LabeledContent("Store", value: model.config.storeURL.lastPathComponent)
                #endif
            }
            .themedRow()
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("About")
    }
}

/// One switch for the sealed work space. Off erases every work event and task on every device and stops the import.
struct WorkSpaceSection: View {
    @EnvironmentObject var engine: SyncEngine
    @State private var status: WorkSpaceStatus?
    @State private var confirmOff = false
    @State private var message: String?
    @State private var busy = false

    var body: some View {
        SwiftUI.Section("Work") {
            if let s = status {
                Toggle("Keep work calendar and tasks", isOn: Binding(get: { s.enabled }, set: { on in on ? set(true) : (confirmOff = true) }))
                    .disabled(busy)
                Text(s.enabled ? "\(s.events ?? 0) work events and \(s.tasks ?? 0) work tasks. Titles and times only; never sent to cloud AI." : "Off. Nothing from work is kept or imported.")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Text(engine.client == nil ? "Hub not configured." : "Loading").foregroundStyle(.secondary)
            }
            if let m = message { Text(m).font(.caption).foregroundStyle(.secondary) }
        }
        .task { await load() }
        .confirmationDialog("Turn off and erase the work space?", isPresented: $confirmOff, titleVisibility: .visible) {
            Button("Erase work data", role: .destructive) { set(false) }
        } message: {
            Text("Every work event and work task is erased from the hub and every device, and the work calendar stops importing. Turning it back on starts empty.")
        }
    }

    private func load() async {
        guard let c = engine.client else { return }
        do { status = try await c.workSpace() } catch { message = (error as? HubError)?.errorDescription ?? error.localizedDescription }
    }

    private func set(_ on: Bool) {
        guard let c = engine.client else { return }
        busy = true
        Task {
            do {
                let r = try await c.setWorkSpace(enabled: on)
                message = on ? "Work space on." : "Erased \(r.erased ?? 0) work items."
                await engine.sync()
                await load()
                if on { await CalendarImporter.shared.runIfReady(reason: "work space on") }
            } catch { message = (error as? HubError)?.errorDescription ?? error.localizedDescription }
            busy = false
        }
    }
}

/// Whose hub this device is paired with: a dot in the hub's color and its name ("Jamie’s hub").
struct HubBadge: View {
    let identity: HubIdentity
    let label: String
    var body: some View {
        HStack(spacing: 6) {
            if let (r, g, b) = identity.rgb {
                Circle().fill(Color(red: r, green: g, blue: b)).frame(width: 10, height: 10).accessibilityHidden(true)
            }
            Text(label)
        }
        .accessibilityElement(children: .combine)
    }
}
