import SwiftUI
import EACore

/// A torrent the assistant showed (since 2026-12-05, CONTRACT.md Tech: torrents), under its reply in the chat, worded
/// as on every device (EACore Torrents, packages/shared torrents.ts): the name, its size, where it came from and the
/// machine it downloads on, then Start and Cancel. Nothing downloads until Start is tapped, which adds exactly this
/// torrent to the owner's own Transmission. Once started the card shows its progress and asks the hub again every 5
/// seconds while it moves and the card is on screen; a card the hub no longer keeps says how it ended from the chat.
struct TorrentProposalCard: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.scenePhase) private var phase
    var t: ChatTorrent
    /// nil until asked; then the card, or `.none` once the hub no longer keeps it.
    @State private var view: TorrentProposalView??
    @State private var busy = false
    @State private var err: String?
    @State private var looks = 0

    var body: some View {
        let shown = view.flatMap { $0 }
        let face = Torrents.face(shown, stored: t.state)
        VStack(alignment: .leading, spacing: 8) {
            Text(Torrents.Texts.title).font(.subheadline.weight(.semibold))
            if view == nil {
                ProgressView().controlSize(.small)
            } else {
                if face.showFacts, let v = shown {
                    Text(verbatim: v.name)
                        .font(.callout.weight(.semibold))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 4) {
                        row(Torrents.Texts.size, Torrents.sizeLine(v))
                        row(Torrents.Texts.from, v.source)
                        row(Torrents.Texts.server, v.machine)
                    }
                    .font(.footnote)
                }
                if let bar = face.progress {
                    ProgressView(value: min(max(bar.percent, 0), 100), total: 100)
                        .tint(bar.done ? AnyShapeStyle(.ok) : nil)
                        .accessibilityLabel(bar.done ? "Downloaded" : "Download progress")
                        .accessibilityValue("\(Int(bar.percent.rounded())) percent")
                }
                Text(verbatim: face.line).font(.footnote).foregroundStyle(face.buttons.isEmpty ? .secondary : .primary)
                if let e = face.error { Text(verbatim: e).font(.footnote).foregroundStyle(.dangerText) }
                if !face.buttons.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(face.buttons, id: \.self) { b in
                            // Start, and Try again (Start once more), are the card's one step forward.
                            if b == .cancel {
                                Button(b.label, role: .destructive) { tap(b) }
                                    .buttonStyle(.bordered)
                                    .accessibilityLabel("Cancel this torrent, \(shown?.name ?? "")")
                            } else {
                                Button(b.label) { tap(b) }
                                    .buttonStyle(.borderedProminent)
                                    .accessibilityLabel("\(b == .retry ? "Try again to start" : "Start downloading") \(shown?.name ?? "")")
                            }
                        }
                        if busy { ProgressView().controlSize(.small) }
                    }
                    .controlSize(.small)
                    .disabled(busy)
                }
            }
            if let err { Text(verbatim: err).font(.footnote).foregroundStyle(.dangerText) }
        }
        .padding(12)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.secondary.opacity(0.35), lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Torrents.Texts.title)
        // Asked when the card shows, then every 5 seconds while it downloads, checks or waits. The task ends when the
        // card leaves the screen (and while the app is in the background), so a card scrolled away asks nothing.
        .task(id: "\(t.id):\(looks):\(phase == .background)") {
            guard phase != .background else { return }
            while !Task.isCancelled {
                do {
                    let v = try await load()
                    view = .some(v)
                    err = nil
                    guard Torrents.face(v, stored: t.state).moving else { return }
                } catch {
                    err = (error as? HubError)?.errorDescription ?? error.localizedDescription
                    // A read that failed while it downloads is asked again: one dropped answer should not freeze it.
                    guard let last = view, Torrents.face(last, stored: t.state).moving else { return }
                }
                try? await Task.sleep(for: .seconds(Torrents.pollSeconds))
            }
        }
    }

    private func row(_ name: String, _ value: String) -> some View {
        GridRow {
            Text(name).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
            Text(verbatim: value).textSelection(.enabled)
        }
    }

    /// The card from the hub (a made-up one in Debug builds' demo chat, -EATorrentDemo).
    private func load() async throws -> TorrentProposalView? {
        #if DEBUG
        if t.id.hasPrefix(TorrentProbe.prefix) { return TorrentProbe.fakeProposal(t.id) }
        #endif
        guard let c = engine.client else { throw HubError.notConfigured }
        return try await c.torrentProposal(t.id)
    }

    private func tap(_ b: TorrentButton) {
        busy = true
        err = nil
        Task {
            defer { busy = false }
            do {
                #if DEBUG
                if t.id.hasPrefix(TorrentProbe.prefix) {
                    view = .some(TorrentProbe.fakeProposalAct(t.id, b))
                    looks += 1
                    return
                }
                #endif
                guard let c = engine.client else { throw HubError.notConfigured }
                view = .some(try await c.torrentProposalAct(t.id, b))
                // Started: the card asks again from here while it downloads.
                looks += 1
            } catch { err = (error as? HubError)?.errorDescription ?? error.localizedDescription }
        }
    }
}
