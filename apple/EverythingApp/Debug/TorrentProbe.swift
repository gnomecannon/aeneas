#if DEBUG
import Foundation
import EACore

/// Debug builds only: made-up torrent cards, so the chat's cards can be seen and photographed without a hub or a
/// Transmission (sample mode included).
///   -EATorrentDemo YES     the Assistant opens a made-up chat in which the assistant showed three torrents: one for
///                          you to start (Start downloads it in about 40 seconds, Cancel drops it), one downloading,
///                          and one done
///   -EATorrentFails YES    Start on the made-up card says Not started, with words like the hub's, and Try again
@MainActor
enum TorrentProbe {
    /// Card ids that are made up here and never asked of a hub.
    static let prefix = "fake-torrent"
    static let proposed = "fake-torrent-proposed"
    static let downloading = "fake-torrent-downloading"
    static let done = "fake-torrent-done"

    /// Each made-up card, and when Start was tapped on it.
    private static var cards: [String: (view: TorrentProposalView, startedAt: Date?)] = [:]

    /// The made-up chat: three questions, each answered with a card.
    static func demoChat() -> AISession {
        let now = ISO.now()
        return AISession(session_id: "debug-torrent-chat", title: "Debian and Ubuntu images", task_type: "auto", created_at: now, last_at: now, messages: [
            AIStoredMessage(role: .user, content: "Can you get me the Debian netinst image as a torrent?", at: now),
            AIStoredMessage(role: .assistant, content: "I found it on the Debian download page. Nothing downloads until you tap Start on the card below.", at: now,
                            torrent_proposals: [ChatTorrent(id: proposed)]),
            AIStoredMessage(role: .user, content: "How is the Ubuntu desktop one doing?", at: now),
            AIStoredMessage(role: .assistant, content: "It is a little under half done, going at about 5 MB a second.", at: now,
                            torrent_proposals: [ChatTorrent(id: downloading, state: "started")]),
            AIStoredMessage(role: .user, content: "And the Debian DVD set from yesterday?", at: now),
            AIStoredMessage(role: .assistant, content: "That one finished downloading.", at: now,
                            torrent_proposals: [ChatTorrent(id: done, state: "started")]),
        ])
    }

    /// A made-up card now. The one started here moves on with the clock: its file list first, then 2.5 percent a
    /// second, then done.
    static func fakeProposal(_ id: String) -> TorrentProposalView? {
        if cards[id] == nil, let v = seed(id) { cards[id] = (v, nil) }
        guard var x = cards[id] else { return nil }
        if x.view.state == "started", let at = x.startedAt {
            let s = Date().timeIntervalSince(at)
            let size = x.view.size ?? 0
            let pct = min(100, ((s - 3) * 2.5 * 10).rounded() / 10)
            x.view.progress = s < 3 ? TorrentProgress(state: "metadata", percent: 0)
                : pct >= 100 ? TorrentProgress(state: "done", percent: 100, size: size)
                : TorrentProgress(state: "downloading", percent: pct, size: size, rate_down: size / 40, eta_s: (100 - pct) / 2.5, peers: 18)
            cards[id] = x
        }
        return x.view
    }

    /// A tap on a made-up card.
    static func fakeProposalAct(_ id: String, _ b: TorrentButton) -> TorrentProposalView? {
        guard var x = cards[id] ?? fakeProposal(id).map({ ($0, nil) }) else { return nil }
        switch b {
        case .start, .retry:
            if UserDefaults.standard.bool(forKey: "EATorrentFails") {
                x.view.state = "failed"
                x.view.error = "Transmission on nas01 refused the user name or password."
            } else {
                x.view.state = "started"
                x.view.error = nil
                x.startedAt = Date()
            }
        case .cancel: x.view.state = "cancelled"
        }
        cards[id] = x
        return fakeProposal(id)
    }

    /// The three cards as the hub would first answer them.
    private static func seed(_ id: String) -> TorrentProposalView? {
        let expires = ISO.string(Date().addingTimeInterval(23 * 3600))
        switch id {
        case proposed:
            return TorrentProposalView(id: id, name: "debian-13.2.0-amd64-netinst.iso", size: 790_626_304, files: 1, source: "cdimage.debian.org",
                                       info_hash: String(repeating: "1", count: 40), machine: "nas01", state: "proposed", expires_at: expires)
        case downloading:
            return TorrentProposalView(id: id, name: "ubuntu-24.04.3-desktop-amd64.iso", size: 6_345_887_744, files: 1, source: "releases.ubuntu.com",
                                       info_hash: String(repeating: "2", count: 40), machine: "nas01", state: "started",
                                       progress: TorrentProgress(state: "downloading", percent: 42.3, size: 6_345_887_744, rate_down: 5_200_000, eta_s: 4300, peers: 24),
                                       expires_at: expires)
        case done:
            return TorrentProposalView(id: id, name: "debian-13.2.0-amd64-DVD", size: 11_700_000_000, files: 3, source: "cdimage.debian.org",
                                       info_hash: String(repeating: "3", count: 40), machine: "nas01", state: "started",
                                       progress: TorrentProgress(state: "done", percent: 100, size: 11_700_000_000), expires_at: expires)
        default: return nil
        }
    }
}
#endif
