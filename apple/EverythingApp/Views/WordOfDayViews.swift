import SwiftUI
import EACore

/// The box every Today card is drawn in (TodayBoardView), and Word of the day's.
struct TodayCardBox<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content() }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
    }
}

/// Today's Word of the day card (part `word`; CONTRACT.md, Word of the day): the word large, then the part of speech and
/// the respelling on one line, the meaning, the example in quotes, and the origin in small type. With no word for the
/// day yet, the button Choose today's word; while the hub chooses, "Choosing today's word..."; when it could not, its
/// sentence and the button again. Nothing else on it can be tapped.
struct WordOfDayCard: View {
    var word: WordOfDay?
    var choosing = false
    var problem: String?
    var onChoose: () -> Void = {}

    var body: some View {
        TodayCardBox {
            Text(Words.Texts.title).font(.headline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            if let word {
                wordView(word)
            } else if choosing {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(Words.Texts.choosing).font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            } else {
                if let problem {
                    Text(StyleGuard.dashes(problem)).font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button(Words.Texts.choose) { onChoose() }
                    .buttonStyle(.bordered)
            }
        }
    }

    private func wordView(_ w: WordOfDay) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(w.word).font(.title.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            if let detail = w.detail {
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
            }
            Text(w.definition).font(.body)
                .fixedSize(horizontal: false, vertical: true)
            if let example = w.example {
                Text("\u{201C}\(example)\u{201D}").font(.subheadline).italic()
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let origin = w.origin {
                Text(origin).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// The card as Today draws it: today's word as synced (the newest for today from the owner's kinds of words), else the
/// one Choose today's word brought back. Showing it never asks the model; only the button does (`POST /words/today`).
/// The kinds are read from the hub when it shows, so a word from kinds since changed is not taken for today's.
struct WordOfDayLiveCard: View {
    @EnvironmentObject var engine: SyncEngine
    var now: Date
    @State private var choosing = false
    @State private var problem: String?
    /// The word the button brought back, and the device's day it was for, until sync brings it.
    @State private var chosen: WordOfDay?
    @State private var chosenOn = ""
    @State private var kinds = SharedConfig.shared.wordKinds

    var body: some View {
        let day = ISO.localDay(now)
        let synced = Words.today(engine.list(.word), kinds: kinds, day: day).flatMap(WordOfDay.init)
        WordOfDayCard(word: synced ?? (chosenOn == day ? chosen : nil), choosing: choosing, problem: problem, onChoose: choose)
            .task(id: engine.client == nil) { await readKinds() }
    }

    /// The owner's kinds of words, kept for the widgets and the next launch.
    private func readKinds() async {
        guard let c = engine.client, let r = try? await withDeadline(15, { try await c.wordSettings() }) else { return }
        SharedConfig.shared.wordKinds = r.kinds
        if r.kinds != kinds {
            kinds = r.kinds
            engine.updateSnapshot()
        }
    }

    private func choose() {
        guard !choosing else { return }
        guard let c = engine.client else { problem = "Connect to the hub first."; return }
        choosing = true
        problem = nil
        Task {
            do {
                let r = try await c.chooseWord()
                if let e = r.word, let w = WordOfDay(e) {
                    chosen = w
                    chosenOn = ISO.localDay(Date())
                    await engine.absorb(e)
                    await readKinds()
                    engine.updateSnapshot()
                } else {
                    problem = r.problem ?? "The hub did not choose a word. Try again in a moment."
                }
            } catch {
                problem = (error as? HubError).map { if case .http(_, let m) = $0, !m.isEmpty { return m }; return $0.errorDescription ?? $0.localizedDescription } ?? error.localizedDescription
            }
            choosing = false
        }
    }
}

/// Settings, Word of the day (while the module is on): one field, Kinds of words, filled with the saved text, the hint,
/// and Save. The hub says what is wrong when it refuses.
struct WordSettingsView: View {
    @EnvironmentObject var engine: SyncEngine
    @State private var kinds = SharedConfig.shared.wordKinds ?? ""
    @State private var saved = SharedConfig.shared.wordKinds ?? ""
    @State private var loaded = false
    @State private var saving = false
    @State private var error: String?
    @State private var done = false

    static var summary: String { SharedConfig.shared.wordKinds ?? Words.defaultKinds }

    var body: some View {
        Form {
            SwiftUI.Section {
                TextField(Words.Texts.kinds, text: $kinds, axis: .vertical)
                    .lineLimit(2...6)
                    .onChange(of: kinds) { _, _ in done = false; error = nil }
                Button(Words.Texts.save) { save() }
                    .disabled(saving || !loaded || kinds == saved)
            } header: {
                Text(Words.Texts.kinds)
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(Words.Texts.hint)
                    if let error { Text(StyleGuard.dashes(error)).foregroundStyle(.dangerText) }
                    else if done { Text(Words.Texts.saved) }
                }
            }
            .themedRow()
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle(Words.Texts.title)
        .task { await load() }
    }

    private func load() async {
        guard let c = engine.client else { loaded = true; return }
        do {
            let r = try await withDeadline(15, { try await c.wordSettings() })
            SharedConfig.shared.wordKinds = r.kinds
            if kinds == saved { kinds = r.kinds }
            saved = r.kinds
        } catch {
            self.error = (error as? HubError)?.errorDescription ?? error.localizedDescription
        }
        loaded = true
    }

    private func save() {
        guard let c = engine.client else { error = "Connect to the hub first."; return }
        saving = true
        error = nil
        Task {
            do {
                let r = try await c.saveWordSettings(kinds: kinds)
                SharedConfig.shared.wordKinds = r.kinds
                kinds = r.kinds
                saved = r.kinds
                done = true
                engine.updateSnapshot()
            } catch {
                self.error = (error as? HubError).map { if case .http(_, let m) = $0, !m.isEmpty { return m }; return $0.errorDescription ?? $0.localizedDescription } ?? error.localizedDescription
            }
            saving = false
        }
    }
}
