import SwiftUI
import EACore

/// An instant action pressed in the bottom bar, in Tech, Instant actions or on a machine's page: a sheet over the screen
/// that is showing, never another screen (CONTRACT.md, Tech: instant actions). Its title and machine, the root line for
/// one that runs as root, Show command (the whole command, monospace), how to undo it, then the run: the pre-flight
/// lines in the danger color when the command is destructive, and "Slide up to run" (in the danger color then), or,
/// while it is not saved for running, why and "Slide up to save" first. After a run: the result line, the exit code,
/// the time and the output with Copy.
struct InstantActionSheet: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var hosts = InstantHosts.shared
    var id: String
    @State private var showCommand = false
    @State private var fetched = false

    var body: some View {
        NavigationStack {
            Group {
                if let e = engine.get(id), !e.isDeleted, let a = InstantActions.Action(e) {
                    // The header names it, so the bar above it stays empty but for Close.
                    ScrollView { content(a).padding() }
                } else if fetched {
                    ContentUnavailableView(InstantActions.Texts.deleted, systemImage: "trash")
                } else {
                    ProgressView()
                }
            }
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(InstantActions.Texts.close) { dismiss() } }
            }
            .themedScreen()
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 520)
        #endif
        .task {
            // Not on this device yet (a bar place synced before its action): asked from the hub.
            if engine.get(id) == nil, let c = engine.client, let e = try? await c.entity(id) { await engine.absorb(e) }
            fetched = true
            await hosts.load(engine)
        }
    }

    private func content(_ a: InstantActions.Action) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                InstantActionBadge(icon: a.icon, color: a.color, size: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text(StyleGuard.dashes(a.title)).font(.headline)
                    Text("On \(a.host), \(InstantActions.shellLabel(a.shell, os: hosts.os(of: a.host)))").font(.subheadline).foregroundStyle(.secondary)
                    if let root = a.rootLine { Text(root).font(.subheadline).foregroundStyle(.secondary) }
                }
            }
            .accessibilityElement(children: .combine)
            DisclosureGroup(InstantActions.Texts.showCommand, isExpanded: $showCommand) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: a.command)
                        .font(.callout.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(8)
                        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                    Text("Time limit: \(InstantActions.durationWords(Double(a.timeoutS))).").font(.caption).foregroundStyle(.secondary)
                }
                .padding(.top, 6)
            }
            if let r = a.rollback {
                VStack(alignment: .leading, spacing: 2) {
                    Text("How to undo it").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Text(verbatim: r).font(.footnote).textSelection(.enabled)
                }
            }
            InstantRunPanel(id: id)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The run of one action, in its sheet and on its page: the slide, the live result while it runs, and what it came to.
/// A press is sent once and never again by itself (HubClient.pressInstantAction): a lost answer follows the run the
/// press started, and when that cannot be told, the slide waits for Check again.
struct InstantRunPanel: View {
    @EnvironmentObject var engine: SyncEngine
    var id: String
    /// On the action's page, where the command and its words are above it already.
    var compact = false
    /// Once a run ended, or the slide saved it: the page reads its recent runs again.
    var onEnded: () -> Void = {}

    enum Phase: Equatable {
        case idle
        case pressing
        case running(InstantActions.Run)
        case ended(InstantActions.Run)
        /// The hub would not run it until it is saved with the slide again: its words.
        case needsSave(String)
        /// The press came to nothing that ran: the hub's words, or that it did not start.
        case notice(String)
        /// The answer was lost and the runs could not be read: whether it ran is not known.
        case unknown
    }

    @State private var phase: Phase = .idle
    /// A new identity for the slide after each run, so it can be slid again.
    @State private var slideKey = 0
    @State private var preflight: PreflightHit?
    @State private var saveError: String?
    @State private var alreadyRunning = false
    /// The press whose answer was lost, for Check again.
    @State private var pressedAt = Date()
    @State private var knownBefore: String?

    var body: some View {
        if let e = engine.get(id), !e.isDeleted, let a = InstantActions.Action(e) {
            panel(a)
                .task(id: "\(a.risk?.rawValue ?? "")|\(a.command)") {
                    preflight = a.risk == .high ? await engine.client?.preflightQuietly(text: a.command) : nil
                }
                #if DEBUG
                // `-EAInstantFakeRun YES` (DebugHooks): a made-up finished run, to photograph what a run shows.
                .onAppear {
                    guard UserDefaults.standard.bool(forKey: "EAInstantFakeRun"), phase == .idle else { return }
                    phase = .ended(InstantActions.Run(id: "fake-run", action_id: id, host: a.host, state: "done", started_at: ISO.now(), exit_code: 0,
                                                      ms: 2100, output: "Restarting nginx\nactive\n"))
                }
                #endif
        }
    }

    @ViewBuilder
    private func panel(_ a: InstantActions.Action) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if a.risk == .high { InstantRiskLines(preflight: preflight) }
            result(a)
            if engine.hostCommands == false {
                Label(InstantActions.Texts.commandsOff, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.warnText)
            }
            if let saveError { Text(saveError).font(.footnote).foregroundStyle(.dangerText) }
            slide(a)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What the last press here came to.
    @ViewBuilder
    private func result(_ a: InstantActions.Action) -> some View {
        switch phase {
        case .idle:
            if !compact, a.approved, a.lastRun != nil {
                Text("Last time: \(a.lastRunLine)").font(.footnote).foregroundStyle(.secondary)
            }
        case .pressing:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Starting.") }.font(.subheadline)
        case .running(let r):
            VStack(alignment: .leading, spacing: 4) {
                if alreadyRunning { Text("It was already running, so this shows that run.").font(.footnote).foregroundStyle(.secondary) }
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        Text(runningLine(r, now: ctx.date)).monospacedDigit()
                    }
                }
                .font(.subheadline.weight(.semibold))
            }
            .accessibilityElement(children: .combine)
        case .ended(let r):
            ended(r, timeoutS: a.timeoutS)
        case .needsSave(let words):
            Text(words).font(.footnote).foregroundStyle(.warnText)
        case .notice(let words):
            Text(words).font(.footnote)
        case .unknown:
            VStack(alignment: .leading, spacing: 6) {
                Text(InstantActions.Texts.unknownRun).font(.footnote).foregroundStyle(.warnText)
                Button("Check again") { checkAgain(a) }.buttonStyle(.bordered).controlSize(.small)
            }
        }
    }

    private func runningLine(_ r: InstantActions.Run, now: Date) -> String {
        guard let start = r.startedAt else { return "Running." }
        let s = max(0, Int(now.timeIntervalSince(start)))
        return "Running. \(Homelab.duration(TimeInterval(s))) so far."
    }

    private func ended(_ r: InstantActions.Run, timeoutS: Int) -> some View {
        let line = r.line(timeoutS: timeoutS)
        let fine = r.state == InstantActions.RunState.done.rawValue
        return VStack(alignment: .leading, spacing: 8) {
            Label(line, systemImage: fine ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(fine ? AnyShapeStyle(StatusStyle.okText) : AnyShapeStyle(StatusStyle.dangerText))
            HStack(spacing: 14) {
                if let code = r.exit_code { Text("Exit code \(code)") }
                if let ms = r.ms { Text("Took \(InstantActions.elapsed(ms))") }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            InstantOutput(run: r)
        }
    }

    @ViewBuilder
    private func slide(_ a: InstantActions.Action) -> some View {
        let busy: Bool = {
            switch phase {
            case .pressing, .running, .unknown: return true
            default: return false
            }
        }()
        if !busy {
            if !a.approved || isNeedsSave {
                if !isNeedsSave { Text(InstantActions.Texts.needsApproval(.never)).font(.footnote).foregroundStyle(.warnText) }
                SlideToRun(danger: false, label: InstantActions.Texts.slideSave, running: InstantActions.Texts.saving, skip: nil,
                           voiceLabel: "Slide up to save \(a.title) for running", actionName: "Save") { save(a) }
                    .id("save-\(slideKey)")
                    .frame(maxWidth: .infinity, alignment: .trailing)
            } else {
                SlideToRun(danger: a.risk == .high, label: InstantActions.Texts.slideRun, running: InstantActions.Texts.running, skip: nil,
                           voiceLabel: "Slide up to run \(a.title) on \(a.host)", actionName: "Run") { press(a) }
                    .id("run-\(slideKey)")
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private var isNeedsSave: Bool { if case .needsSave = phase { return true }; return false }

    /// The slide that saves it for running: exactly the fields shown, through the hub's approve route.
    private func save(_ a: InstantActions.Action) {
        guard let c = engine.client else { saveError = "Connect to your hub to save it for running."; slideKey += 1; return }
        saveError = nil
        Task {
            do {
                let saved = try await c.approveInstantAction(id, fields: a.approveFields)
                await engine.absorb(saved)
                phase = .idle
            } catch {
                saveError = Homelab.errorText(error)
            }
            slideKey += 1
            onEnded()
        }
    }

    /// The slide that runs it: one press, followed to its end.
    private func press(_ a: InstantActions.Action) {
        guard let c = engine.client else { phase = .notice("Connect to your hub to run it."); slideKey += 1; return }
        phase = .pressing
        alreadyRunning = false
        pressedAt = Date()
        knownBefore = a.lastRun?.id
        let at = pressedAt, before = knownBefore
        Task {
            do {
                let answer = try await c.pressInstantAction(id, pressedAt: at, knownBefore: before)
                await take(answer, client: c)
            } catch is InstantActions.UnknownRun {
                phase = .unknown
            } catch {
                phase = .notice(Homelab.errorText(error))
            }
            slideKey += 1
            onEnded()
            await engine.sync()
        }
    }

    private func take(_ answer: InstantActions.RunAnswer, client c: HubClient) async {
        switch answer {
        case .run(let r, _): await follow(r, client: c)
        case .alreadyRunning(let r):
            alreadyRunning = true
            await follow(r, client: c)
        case .needsApproval(_, let message): phase = .needsSave(message)
        case .notStarted: phase = .notice(InstantActions.Texts.notStarted)
        }
    }

    /// Until it ends; then with its output, which only the run's own page carries.
    private func follow(_ r: InstantActions.Run, client c: HubClient) async {
        phase = .running(r)
        do {
            let end: InstantActions.Run
            if r.running {
                end = try await c.followInstantRun(id, runId: r.id) { run in
                    await MainActor.run { if run.running { phase = .running(run) } }
                }
            } else {
                end = (try? await c.instantRun(id, runId: r.id)) ?? r
            }
            phase = .ended(end)
        } catch {
            phase = .notice(Homelab.errorText(error))
        }
    }

    /// After a lost answer the runs could not be read: read them again, never send the run again.
    private func checkAgain(_ a: InstantActions.Action) {
        guard let c = engine.client else { return }
        let at = pressedAt, before = knownBefore
        Task {
            guard let runs = try? await c.instantRuns(id, limit: 1) else { return }
            if let newest = runs.first, InstantActions.followable(newest, pressedAt: at, knownBefore: before) {
                await follow(newest, client: c)
            } else {
                phase = .notice(InstantActions.Texts.notStarted)
            }
            slideKey += 1
            onEnded()
        }
    }
}
