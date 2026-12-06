import SwiftUI
import EACore

/// A torrent the assistant showed, under its answer on the Watch's Ask page (since 2026-12-05): the name, its size,
/// the card's line, then Start and Cancel (Try again when Transmission did not take it). Nothing downloads until Start
/// is tapped. Small on purpose: where it came from and how it goes are on the iPhone's card. Asked again every 5
/// seconds while it downloads and the card is on screen.
struct WatchTorrentProposalCard: View {
    @EnvironmentObject var engine: SyncEngine
    var t: ChatTorrent
    @State private var view: TorrentProposalView??
    @State private var busy = false
    @State private var err: String?
    @State private var looks = 0

    var body: some View {
        let shown = view.flatMap { $0 }
        let face = Torrents.face(shown, stored: t.state)
        VStack(alignment: .leading, spacing: 4) {
            Text(Torrents.Texts.title).font(.caption2.weight(.semibold))
            if view != nil {
                if face.showFacts, let v = shown {
                    Text(verbatim: v.name).font(.caption2.weight(.semibold)).lineLimit(3)
                    Text(verbatim: Torrents.sizeLine(v)).font(.caption2).foregroundStyle(.secondary)
                }
                Text(verbatim: face.line).font(.caption2)
                if let e = face.error { Text(verbatim: e).font(.caption2).foregroundStyle(.orange) }
                ForEach(face.buttons, id: \.self) { b in
                    Button(b.label, role: b == .cancel ? .destructive : nil) { tap(b) }
                        .disabled(busy)
                }
            }
            if let err { Text(verbatim: err).font(.caption2).foregroundStyle(.orange) }
        }
        .padding(6)
        .background(Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Torrents.Texts.title)
        .task(id: "\(t.id):\(looks)") {
            while !Task.isCancelled {
                guard let c = engine.readyClient() else { return }
                do {
                    let v = try await c.torrentProposal(t.id)
                    view = .some(v)
                    err = nil
                    guard Torrents.face(v, stored: t.state).moving else { return }
                } catch { err = (error as? HubError)?.errorDescription ?? error.localizedDescription; return }
                try? await Task.sleep(for: .seconds(Torrents.pollSeconds))
            }
        }
    }

    private func tap(_ b: TorrentButton) {
        guard let c = engine.readyClient() else { err = "Not connected to the hub"; return }
        busy = true
        err = nil
        Task {
            defer { busy = false }
            do { view = .some(try await c.torrentProposalAct(t.id, b)); looks += 1 } catch { err = (error as? HubError)?.errorDescription ?? error.localizedDescription }
        }
    }
}
