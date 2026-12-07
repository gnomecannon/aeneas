import SwiftUI
import EACore

// Tech, Instant actions (CONTRACT.md section 3, Tech: instant actions): buttons that each run one saved command on one
// of the owner's machines, after a slide. The list, an action's page (its command, recent runs and Add to bottom bar),
// and the editor. Pressing an action anywhere opens its sheet (InstantActionSheet.swift), never another screen.

// MARK: shared bits

extension InstantActions.Tint {
    /// The fill: the theme's accent or one of its status colors.
    var fill: AnyShapeStyle {
        switch self {
        case .accent: return AnyShapeStyle(.tint)
        case .danger: return AnyShapeStyle(StatusStyle.danger)
        case .warn: return AnyShapeStyle(StatusStyle.warn)
        case .ok: return AnyShapeStyle(StatusStyle.ok)
        }
    }

    /// Words and symbols on the fill, white or a dark ink, whichever reads.
    var onFill: AnyShapeStyle {
        switch self {
        case .accent: return AnyShapeStyle(.onAccent)
        case .danger: return AnyShapeStyle(StatusStyle(tone: .danger, use: .on))
        case .warn: return AnyShapeStyle(StatusStyle(tone: .warn, use: .on))
        case .ok: return AnyShapeStyle(StatusStyle(tone: .ok, use: .on))
        }
    }
}

/// An action's icon in its color, a rounded square as the system draws an app's settings rows.
struct InstantActionBadge: View {
    var icon: InstantActions.Icon
    var color: InstantActions.Tint
    var size: CGFloat = 32

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            .fill(color.fill)
            .frame(width: size, height: size)
            .overlay {
                Image(systemName: icon.symbol)
                    .symbolVariant(.fill)
                    .font(.system(size: size * 0.5, weight: .semibold))
                    .foregroundStyle(color.onFill)
            }
            .accessibilityHidden(true)
    }
}

/// The machines an action can run on, read once per launch and kept: the editor's picker and the shells' names.
@MainActor
final class InstantHosts: ObservableObject {
    static let shared = InstantHosts()
    @Published private(set) var hosts: [InstantActions.Host] = []
    @Published private(set) var error: String?
    @Published private(set) var loaded = false

    func os(of host: String) -> String? { hosts.first { $0.name == InstantActions.hostKey(host) }?.os }

    func load(_ engine: SyncEngine, force: Bool = false) async {
        guard force || !loaded, let c = engine.client else {
            if engine.client == nil { error = "Connect to your hub to choose a machine." }
            return
        }
        do {
            hosts = try await c.instantHosts()
            error = nil
            loaded = true
        } catch {
            self.error = Homelab.errorText(error)
        }
    }
}

extension AppModel {
    /// Add to bottom bar (`BarSetting.adding`): nil when it went in or was there already, else why not.
    @discardableResult
    func addToBar(actionId: String) -> String? {
        let feel = FeelController.shared
        guard let next = feel.settings.shownBar.adding(BarScreen.actionId(actionId)) else { return InstantActions.Texts.barFull }
        if next != feel.settings.shownBar { feel.setBar(next) }
        return nil
    }

    func inBar(actionId: String) -> Bool { FeelController.shared.settings.shownBar.position(of: BarScreen.actionId(actionId)) != nil }
}

/// Add to bottom bar on an action's page and the assistant's card: once it is there, "In the bottom bar"; when the bar
/// is full, the way to make room.
struct InstantAddToBar: View {
    @EnvironmentObject var model: AppModel
    @ObservedObject private var feel = FeelController.shared
    var actionId: String
    @State private var full = false

    var body: some View {
        if model.inBar(actionId: actionId) {
            Label(InstantActions.Texts.inBar, systemImage: "checkmark.circle")
                .foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Button { full = model.addToBar(actionId: actionId) != nil } label: {
                    Label(InstantActions.Texts.addToBar, systemImage: "rectangle.bottomhalf.inset.filled")
                }
                if full { Text(InstantActions.Texts.barFull).font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }
}

// MARK: the list

/// Tech, Instant actions: every action with its machine and last run. A press opens its sheet, where it runs after a
/// slide; the info button opens its page.
struct InstantActionsView: View {
    @EnvironmentObject var engine: SyncEngine
    @EnvironmentObject var model: AppModel
    @Environment(\.phoneBar) private var phoneBar
    @State private var creating = false
    @State private var pressed: PressedAction?
    @State private var details: String?
    @State private var editing: Entity?

    private var actions: [Entity] {
        engine.list(.instant_action, space: .personal)
            .sorted { $0.str("title").localizedCaseInsensitiveCompare($1.str("title")) == .orderedAscending }
    }

    var body: some View {
        List {
            SwiftUI.Section {
                Text(InstantActions.Texts.intro).font(.subheadline).foregroundStyle(.secondary)
                if engine.hostCommands == false {
                    Label(InstantActions.Texts.commandsOff, systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(.warnText)
                }
            }
            .themedRow()
            if !actions.isEmpty {
                SwiftUI.Section {
                    ForEach(actions) { e in
                        InstantActionRow(entity: e, onPress: { pressed = PressedAction(id: e.id) }, onDetails: { details = e.id })
                            .deleteSwipe(e.id)
                            .contextMenu {
                                Button("Details", systemImage: "info.circle") { details = e.id }
                                Button("Edit", systemImage: "pencil") { editing = e }
                                if !model.inBar(actionId: e.id) {
                                    Button(InstantActions.Texts.addToBar, systemImage: "rectangle.bottomhalf.inset.filled") { model.addToBar(actionId: e.id) }
                                }
                            }
                    }
                }
                .themedRow()
            }
        }
        .themedScreen()
        .navigationTitle(InstantActions.Texts.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { creating = true } label: { Label("New instant action", systemImage: "plus") }
            }
        }
        .overlay {
            if actions.isEmpty {
                EmptyState(text: InstantActions.Texts.none, symbol: "bolt.circle",
                           help: "Save a command you run often, such as restarting a service, and run it from here or the bottom bar with a slide.",
                           actionTitle: "New instant action") { creating = true }
            }
        }
        .pageDestination(item: $details) { InstantActionDetailView(id: $0) }
        .sheet(isPresented: $creating) { InstantActionEditor(entry: nil, host: nil) }
        .sheet(item: $editing) { e in InstantActionEditor(entry: e, host: nil) }
        .sheet(item: $pressed) { p in InstantActionSheet(id: p.id) }
        .refreshable { await engine.sync() }
        #if DEBUG
        .task { await debugLaunch() }
        #endif
    }

    #if DEBUG
    /// `-EAInstantEditor new` or an action's id: the editor opens over the list; `-EAInstantDetails <id>`: its page;
    /// `-EAInstantSheet <id>` on the iPad and Mac: its sheet, as a press in the list opens it (on the iPhone PhoneRoot
    /// opens it as a press in the bottom bar does).
    private func debugLaunch() async {
        let d = UserDefaults.standard
        try? await Task.sleep(for: .seconds(1))
        if let id = d.string(forKey: "EAInstantDetails"), !id.isEmpty { details = id }
        if let e = d.string(forKey: "EAInstantEditor"), !e.isEmpty {
            if e == "new" { creating = true } else { editing = engine.get(e) }
        }
        if phoneBar == nil, let id = d.string(forKey: "EAInstantSheet"), !id.isEmpty { pressed = PressedAction(id: id) }
    }
    #endif
}

/// The action a press opens the sheet for.
struct PressedAction: Identifiable, Hashable { var id: String }

/// One action in a list: its icon and title, the machine, and the last run's line. The row is the button that opens
/// the sheet; the info button beside it opens the action's page.
struct InstantActionRow: View {
    var entity: Entity
    var showHost = true
    var onPress: () -> Void
    var onDetails: (() -> Void)?

    var body: some View {
        let a = InstantActions.Action(entity)
        HStack(spacing: 12) {
            Button(action: onPress) {
                HStack(spacing: 12) {
                    InstantActionBadge(icon: a?.icon ?? .bolt, color: a?.color ?? .accent)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(StyleGuard.dashes(a?.title ?? entity.str("title"))).font(.body.weight(.medium)).foregroundStyle(Color.primary)
                        subtitle(a).font(.caption).lineLimit(2)
                    }
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityHint("Opens it, to run with a slide")
            if let onDetails {
                Button(action: onDetails) { Image(systemName: "info.circle").imageScale(.large) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Details of \(a?.title ?? "this action")")
            }
        }
        .padding(.vertical, 2)
    }

    /// The machine and the last run's line as one run of text, so a long line wraps under the machine's name rather
    /// than beside it.
    private func subtitle(_ a: InstantActions.Action?) -> Text {
        guard let a else { return Text("") }
        let line = Text(a.approved ? a.lastRunLine : "Not saved for running yet.").foregroundStyle(lastTone(a))
        guard showHost else { return line }
        return Text(a.host).monospaced().foregroundStyle(Color.secondary) + Text("  ") + line
    }

    private func lastTone(_ a: InstantActions.Action?) -> AnyShapeStyle {
        guard let a else { return AnyShapeStyle(Color.secondary) }
        if !a.approved { return AnyShapeStyle(StatusStyle.warnText) }
        guard let last = a.lastRun else { return AnyShapeStyle(Color.secondary) }
        switch last.state {
        case .failed: return AnyShapeStyle(StatusStyle.dangerText)
        case .interrupted: return AnyShapeStyle(StatusStyle.warnText)
        default: return AnyShapeStyle(Color.secondary)
        }
    }
}

// MARK: an action's page

/// One action: what it runs and where, its run (with the slide, as in the sheet), its recent runs with their output,
/// and Add to bottom bar. Edit opens the editor.
struct InstantActionDetailView: View {
    @EnvironmentObject var engine: SyncEngine
    @EnvironmentObject var model: AppModel
    @ObservedObject private var hosts = InstantHosts.shared
    var id: String
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var runs: [InstantActions.Run] = []
    @State private var runsError: String?
    @State private var opened: String?
    @State private var outputs: [String: InstantActions.Run] = [:]
    @State private var unapproveError: String?

    /// Take back approval (`POST /instant-actions/:id/unapprove`): the hub's answer is the action as it now is.
    private func unapprove() async {
        guard let c = engine.client else { return }
        do {
            let e = try await c.unapproveInstantAction(id)
            await engine.absorb([e])
            unapproveError = nil
        } catch {
            unapproveError = (error as? HubError)?.errorDescription ?? error.localizedDescription
        }
    }

    var body: some View {
        if let e = engine.get(id), !e.isDeleted, let a = InstantActions.Action(e) {
            content(e, a)
        } else {
            ContentUnavailableView(InstantActions.Texts.deleted, systemImage: "trash", description: Text("Go back to the list."))
        }
    }

    private func content(_ e: Entity, _ a: InstantActions.Action) -> some View {
        Form {
            SwiftUI.Section {
                HStack(spacing: 12) {
                    InstantActionBadge(icon: a.icon, color: a.color, size: 44)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(StyleGuard.dashes(a.title)).font(.title3.weight(.semibold))
                        Text("On \(a.host), \(InstantActions.shellLabel(a.shell, os: hosts.os(of: a.host)))").font(.subheadline).foregroundStyle(.secondary)
                        if let root = a.rootLine { Text(root).font(.subheadline).foregroundStyle(.secondary) }
                    }
                }
                .accessibilityElement(children: .combine)
                Text(savedLine(a)).font(.footnote).foregroundStyle(a.approved ? AnyShapeStyle(Color.secondary) : AnyShapeStyle(StatusStyle.warnText))
                if a.byAssistant, !a.approved {
                    Text(InstantActions.Texts.assistantWrote).font(.footnote)
                }
            }
            SwiftUI.Section {
                Text(verbatim: a.command)
                    .font(.callout.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(InstantActions.Texts.copy, systemImage: "doc.on.doc") { Homelab.copy(a.command) }
            } header: {
                Text("Command")
            } footer: {
                Text("Time limit: \(InstantActions.durationWords(Double(a.timeoutS))).")
            }
            if let r = a.rollback {
                SwiftUI.Section("How to undo it") {
                    Text(verbatim: r).font(.callout).textSelection(.enabled)
                }
            }
            SwiftUI.Section {
                InstantRunPanel(id: id, compact: true) { Task { await loadRuns() } }
            } header: {
                Text("Run")
            }
            SwiftUI.Section {
                if let runsError { Text(runsError).font(.footnote).foregroundStyle(.secondary) }
                if runs.isEmpty, runsError == nil { Text(InstantActions.Texts.noRuns).font(.subheadline).foregroundStyle(.secondary) }
                ForEach(runs) { r in runRow(r, timeoutS: a.timeoutS) }
            } header: {
                Text(InstantActions.Texts.recentRuns)
            }
            SwiftUI.Section {
                InstantAddToBar(actionId: id)
            } footer: {
                Text("A press in the bottom bar opens this action to run with a slide.")
            }
            SwiftUI.Section {
                // As on the web: an action saved for running can be taken back without deleting it.
                if a.approved {
                    Button("Take back approval") { Task { await unapprove() } }
                }
                Button("Delete instant action", role: .destructive) { confirmDelete = true }
            } footer: {
                if a.approved { Text("It stays here, and runs only after you slide Slide up to save again.") }
                if let unapproveError { Text(unapproveError).foregroundStyle(StatusStyle.dangerText) }
            }
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle(InstantActions.Texts.one)
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button("Edit") { editing = true } }
        }
        .sheet(isPresented: $editing) { InstantActionEditor(entry: e, host: nil) }
        .confirmationDialog("Delete this instant action?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await engine.softDelete(id) } }
        } message: {
            Text("It leaves the bottom bar too. Its runs stay in the change journal.")
        }
        .task {
            await hosts.load(engine)
            await loadRuns()
        }
        .refreshable { await loadRuns() }
    }

    private func savedLine(_ a: InstantActions.Action) -> String {
        guard a.approved else { return InstantActions.Texts.needsApproval(.never) }
        let when = Homelab.ago(a.approvedAt)
        if let on = a.approvedOn, !on.isEmpty { return "Saved for running on \(on), \(when)." }
        return "Saved for running \(when)."
    }

    @ViewBuilder
    private func runRow(_ r: InstantActions.Run, timeoutS: Int) -> some View {
        let open = opened == r.id
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy(duration: 0.2)) { opened = open ? nil : r.id }
                if !open, outputs[r.id] == nil { Task { await loadOutput(r) } }
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(r.line(timeoutS: timeoutS)).foregroundStyle(Color.primary)
                        Text(Homelab.ago(r.started_at)).font(.caption).foregroundStyle(Color.secondary)
                    }
                    Spacer()
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption).foregroundStyle(Color.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            if open {
                if let full = outputs[r.id] {
                    InstantOutput(run: full)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
        }
    }

    private func loadRuns() async {
        guard let c = engine.client else { runsError = "Connect to your hub to see its runs."; return }
        do {
            runs = try await c.instantRuns(id, limit: 10)
            runsError = nil
        } catch {
            runsError = Homelab.errorText(error)
        }
    }

    private func loadOutput(_ r: InstantActions.Run) async {
        guard let c = engine.client else { return }
        if let full = try? await c.instantRun(id, runId: r.id) { outputs[r.id] = full }
        else { outputs[r.id] = r }
    }
}

/// A run's output, monospace, with Copy: what the hub kept (redacted, at most 20,000 characters), or why there is none.
struct InstantOutput: View {
    var run: InstantActions.Run

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let out = run.output, !out.isEmpty {
                ScrollView {
                    Text(verbatim: out)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(8)
                }
                .frame(maxHeight: 240)
                .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                Button(InstantActions.Texts.copy, systemImage: "doc.on.doc") { Homelab.copy(out) }
                    .buttonStyle(.borderless)
                    .font(.subheadline)
            } else {
                Text(run.output == nil && !run.running ? InstantActions.Texts.outputGone : InstantActions.Texts.noOutput)
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

// MARK: the editor

/// A new action or a change to one: its title, machine (from the hub's list), shell (those the machine's OS offers),
/// Run as root with its sudo password item (on Linux and Mac machines), command, time limit, how to undo it, icon and
/// color. Save as draft writes it through sync and never saves it for running; the slide saves it for running (the
/// hub's approve route, with exactly the fields shown). Changing the machine, shell, command, time limit, Run as root or
/// sudo password of one saved for running says first that it will need the slide again (`clearsApproval`).
struct InstantActionEditor: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var hosts = InstantHosts.shared
    var entry: Entity?
    var host: String?

    @State private var newId = UUID().uuidString.lowercased()
    @State private var title = ""
    @State private var hostName = ""
    @State private var shell: InstantActions.Shell = .default
    @State private var command = ""
    @State private var timeoutS = InstantActions.Limits.timeoutDefault
    @State private var asRoot = false
    /// The password manager item whose password sudo gets: its name, never a password.
    @State private var sudoItem = ""
    @State private var rollback = ""
    @State private var icon: InstantActions.Icon = .bolt
    @State private var color: InstantActions.Tint = .accent
    @State private var loaded = false
    @State private var error: String?
    @State private var saving = false
    @State private var confirmDelete = false
    /// Save as draft over one saved for running, changing what it runs: said first, as it then needs the slide again.
    @State private var confirmDraft = false

    /// The time limits offered, and the one stored when it is not among them.
    private static let limits = [10, 30, 60, 120, 300, 600, 1800, 3600]

    private var id: String { entry?.id ?? newId }
    private var os: String? { hosts.os(of: hostName) }
    private var offered: [InstantActions.Shell] {
        let s = hosts.hosts.first { $0.name == InstantActions.hostKey(hostName) }?.offered ?? InstantActions.Shell.allCases
        return s.contains(shell) ? s : s + [shell]
    }
    private var fields: InstantActions.ApproveFields {
        InstantActions.ApproveFields(title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                                     host: InstantActions.hostKey(hostName), shell: shell.rawValue, command: InstantActions.normalizedLines(command),
                                     timeout_s: timeoutS, as_root: asRoot, sudo_item: sudoItem,
                                     rollback: rollback.isEmpty ? nil : InstantActions.normalizedLines(rollback),
                                     icon: icon.rawValue, color: color.rawValue)
    }
    private var problems: [InstantActions.Field: String] {
        InstantActions.problems(title: title, host: hostName, shell: shell, command: InstantActions.normalizedLines(command), timeoutS: timeoutS,
                                rollback: InstantActions.normalizedLines(rollback), os: hosts.loaded ? os : nil, asRoot: asRoot, sudoItem: sudoItem)
    }
    /// What the editor would write over what is stored, for the "needs the slide again" line.
    private var changesApproval: Bool {
        guard let e = entry, InstantActions.approved(e.fields) else { return false }
        return InstantActions.clearsApproval(stored: e.fields, patch: fields.draft)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
            Form {
                SwiftUI.Section {
                    TextField("Title", text: $title, prompt: Text("Restart the web server")).font(.title3)
                    problem(.title)
                }
                SwiftUI.Section {
                    machinePicker
                    problem(.machineName)
                    Picker("Shell", selection: $shell) {
                        ForEach(offered) { s in Text(InstantActions.shellLabel(s, os: os)).tag(s) }
                    }
                    problem(.shell)
                    // On Linux and Mac machines; kept in view while it is on and the machine's OS is not known yet.
                    if InstantActions.rootOffered(os) || asRoot { rootRows }
                } header: {
                    Text("Where it runs")
                } footer: {
                    if let e = hosts.error { Text(e) }
                }
                SwiftUI.Section {
                    TextEditor(text: $command)
                        .font(.callout.monospaced())
                        .frame(minHeight: 140)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .accessibilityLabel("Command")
                    problem(.command)
                } header: {
                    Text("Command")
                } footer: {
                    Text("Secrets go in by name, as {{secret:Name}}, and are filled from your password manager only when it runs.")
                }
                SwiftUI.Section {
                    Picker("Time limit", selection: $timeoutS) {
                        ForEach(limitChoices, id: \.self) { s in Text(InstantActions.durationWords(Double(s))).tag(s) }
                    }
                    problem(.timeLimit)
                } footer: {
                    Text("A run still going then is stopped, with everything it started.")
                }
                SwiftUI.Section {
                    TextEditor(text: $rollback)
                        .font(.callout)
                        .frame(minHeight: 60)
                        .autocorrectionDisabled()
                        .accessibilityLabel("How to undo it")
                    problem(.rollback)
                } header: {
                    Text("How to undo it, optional")
                } footer: {
                    Text("In words or as a command. Shown before it runs, and kept with each run in the change journal.")
                }
                SwiftUI.Section("Look") {
                    iconPicker
                    colorPicker
                }
                SwiftUI.Section {
                    if changesApproval { Text(InstantActions.Texts.willNeedSlide).font(.footnote).foregroundStyle(.warnText) }
                    if let error { Text(error).font(.footnote).foregroundStyle(.dangerText) }
                    Button(InstantActions.Texts.saveDraft) { if changesApproval { confirmDraft = true } else { saveDraft() } }
                        .disabled(!problems.isEmpty || saving)
                    VStack(alignment: .trailing, spacing: 8) {
                        Text("Read the command once more. Saving it for running lets it run with a slide from here or the bottom bar.")
                            .font(.footnote).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        SlideToRun(danger: false, label: InstantActions.Texts.slideSave, running: InstantActions.Texts.saving, skip: nil,
                                   voiceLabel: "Slide up to save this action for running", actionName: "Save") { approve() }
                            .id(slideKey)
                            .disabled(!problems.isEmpty)
                            .opacity(problems.isEmpty ? 1 : 0.4)
                    }
                    .id("save")
                }
                if entry != nil {
                    SwiftUI.Section { Button("Delete instant action", role: .destructive) { confirmDelete = true } }
                }
            }
            .formStyle(.grouped)
            #if DEBUG
            // `-EAScrollTo save` (DebugHooks): the editor opens scrolled to its slide, for screenshots.
            .task {
                guard UserDefaults.standard.string(forKey: "EAScrollTo") == "save" else { return }
                try? await Task.sleep(for: .seconds(1))
                proxy.scrollTo("save", anchor: .bottom)
            }
            #endif
            }
            .navigationTitle(entry == nil ? "New instant action" : "Edit instant action")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .confirmationDialog("Delete this instant action?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    if let e = entry { Task { await engine.softDelete(e.id) } }
                    dismiss()
                }
            }
            .confirmationDialog("Save as a draft?", isPresented: $confirmDraft, titleVisibility: .visible) {
                Button(InstantActions.Texts.saveDraft) { saveDraft() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(InstantActions.Texts.willNeedSlide)
            }
            .onAppear(perform: load)
            .task { await hosts.load(engine) }
            .onChange(of: hostName) { _, _ in
                if !offered.contains(shell) || !(os.map { InstantActions.shellAllowed(shell, os: $0) } ?? true) { shell = .default }
                // A machine that runs nothing as root (Windows): the switch is gone, so it is off.
                if let os, !InstantActions.rootOffered(os) { asRoot = false; sudoItem = "" }
            }
        }
        #if os(macOS)
        .frame(minWidth: 540, minHeight: 680)
        #endif
    }

    /// Run as root, and while it is on, the sudo password item with what it is for. Turning it on picks Bash when the
    /// shell was the default one; turning it off clears the item.
    @ViewBuilder
    private var rootRows: some View {
        Toggle(InstantActions.Texts.asRoot, isOn: Binding(get: { asRoot }, set: { on in
            asRoot = on
            if on, shell == .default { shell = .bash }
            if !on { sudoItem = "" }
        }))
        .toggleStyle(.switch)
        problem(.asRoot)
        if asRoot {
            VStack(alignment: .leading, spacing: 6) {
                LabeledContent(InstantActions.Texts.sudoItem) {
                    TextField(InstantActions.Texts.sudoItem, text: $sudoItem, prompt: Text("None"))
                        .multilineTextAlignment(.trailing)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                }
                problem(.sudoItem)
                Text(InstantActions.Texts.sudoItemHint).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    /// A new identity for the slide each time the fields change, so one that saved and failed can be slid again.
    @State private var slideKey = 0

    private var limitChoices: [Int] { Self.limits.contains(timeoutS) ? Self.limits : (Self.limits + [timeoutS]).sorted() }

    @ViewBuilder
    private func problem(_ f: InstantActions.Field) -> some View {
        // Said once something was typed, so a new editor does not open on a list of what is missing.
        if let p = problems[f], touched(f) {
            Text(p).font(.footnote).foregroundStyle(.dangerText)
        }
    }

    private func touched(_ f: InstantActions.Field) -> Bool {
        switch f {
        case .title: return !title.isEmpty
        case .command: return !command.isEmpty
        case .machineName: return !hostName.isEmpty
        default: return true
        }
    }

    private var machinePicker: some View {
        Picker("Machine", selection: $hostName) {
            if hostName.isEmpty { Text("Choose").tag("") }
            ForEach(hosts.hosts) { h in
                Text(h.local ? "\(h.name) (the hub's own)" : h.name).tag(h.name)
            }
            // A machine the hub no longer lists, kept so the editor shows what is stored.
            if !hostName.isEmpty, !hosts.hosts.contains(where: { $0.name == InstantActions.hostKey(hostName) }) {
                Text(hostName).tag(hostName)
            }
        }
    }

    private var iconPicker: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
            ForEach(InstantActions.Icon.allCases) { i in
                Button { icon = i } label: {
                    Image(systemName: i.symbol)
                        .symbolVariant(.fill)
                        .font(.title3)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(i == icon ? AnyShapeStyle(color.fill.opacity(0.25)) : AnyShapeStyle(Color.secondary.opacity(0.08)),
                                    in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay {
                            if i == icon { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(color.fill, lineWidth: 2) }
                        }
                }
                .buttonStyle(.borderless)
                .foregroundStyle(i == icon ? color.fill : AnyShapeStyle(Color.secondary))
                .accessibilityLabel(i.label)
                .accessibilityAddTraits(i == icon ? .isSelected : [])
            }
        }
        .padding(.vertical, 4)
    }

    private var colorPicker: some View {
        HStack(spacing: 14) {
            ForEach(InstantActions.Tint.allCases) { t in
                Button { color = t } label: {
                    Circle().fill(t.fill)
                        .frame(width: 30, height: 30)
                        .overlay { if t == color { Image(systemName: "checkmark").font(.footnote.weight(.bold)).foregroundStyle(t.onFill) } }
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(t.label)
                .accessibilityAddTraits(t == color ? .isSelected : [])
            }
            Spacer()
        }
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        guard let e = entry, let a = InstantActions.Action(e) else {
            hostName = host.map(InstantActions.hostKey) ?? ""
            return
        }
        title = a.title
        hostName = a.host
        shell = a.shell
        command = a.command
        timeoutS = a.timeoutS
        asRoot = a.asRoot
        sudoItem = a.sudoItem ?? ""
        rollback = a.rollback ?? ""
        icon = a.icon
        color = a.color
    }

    /// Through sync, never saved for running. Only what changed goes for one that exists: an empty rollback or sudo
    /// password item, or Run as root off, is no change to one that never had them.
    private func saveDraft() {
        let f = fields.draft
        if let e = entry {
            let unset: [String: JSONValue] = ["rollback": "", "sudo_item": "", "as_root": false]
            let changed = f.filter { e.fields[$0.key] != $0.value && !(e.fields[$0.key] == nil && unset[$0.key] == $0.value) }
            if !changed.isEmpty { Task { _ = await engine.update(e.id, fields: changed) } }
        } else {
            Task { _ = await engine.create(kind: .instant_action, space: .personal, fields: f, id: newId) }
        }
        dismiss()
    }

    /// The slide: the hub writes exactly these fields and keeps its approval of them.
    private func approve() {
        guard problems.isEmpty, let c = engine.client else {
            error = engine.client == nil ? "Connect to your hub to save it for running." : nil
            slideKey += 1
            return
        }
        saving = true
        error = nil
        let body = fields, isNew = entry == nil
        Task {
            defer { saving = false }
            do {
                let saved = try await c.approveInstantAction(id, fields: body, create: isNew)
                await engine.absorb(saved)
                dismiss()
            } catch {
                self.error = Homelab.errorText(error)
                slideKey += 1
            }
        }
    }
}

/// The pre-flight lines of a destructive command (risk `high`), in the danger color: the hub's backup, check and
/// rollback lines (`POST /preflight`), or, while the hub cannot be asked, one line that says what kind of command it is.
struct InstantRiskLines: View {
    var preflight: PreflightHit?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let p = preflight {
                Text(p.backup); Text(p.verify); Text(p.rollback)
            } else {
                Text("This command can delete or change things for good.")
            }
        }
        .font(.footnote)
        .foregroundStyle(.dangerText)
        .accessibilityElement(children: .combine)
    }
}
