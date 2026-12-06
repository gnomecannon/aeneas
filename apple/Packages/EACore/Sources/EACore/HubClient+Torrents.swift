import Foundation

// Torrents (CONTRACT.md Tech: torrents; module `homelab`): the torrent server in Settings, Machines, and the cards under
// the assistant's replies. Every route is the owner's own: the assistant's tools reach none of them, and only the
// owner's Start on a card adds a torrent to Transmission.

/// The empty body of a card's taps and of Check.
private struct NoBody: Encodable {}

extension HubClient {
    static func torrentPath(_ id: String, _ rest: String = "") -> String {
        "torrents/proposals/\(id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")\(rest)"
    }

    /// `GET /torrents/server`: the server (nil while none is set), the machines it can be on, and the default address.
    public func torrentServer() async throws -> TorrentServerSetup { try await get("torrents/server", as: TorrentServerSetup.self) }

    /// `PUT /torrents/server`: names the server. The hub checks it and answers 422 with a sentence for what it refuses
    /// (a Windows machine, an address that is not an RPC address or a socket path, a password given two ways).
    @discardableResult
    public func setTorrentServer(_ server: TorrentServer) async throws -> TorrentServer? {
        struct R: Decodable { var server: TorrentServer? }
        return try await post("torrents/server", server, as: R.self, method: "PUT").server
    }

    /// `DELETE /torrents/server`: no torrent server, so the assistant's torrent tools are no longer offered.
    public func removeTorrentServer() async throws { _ = try await send("DELETE", "torrents/server") }

    /// `POST /torrents/server/check`: Transmission's version. When it does not answer, the hub's words come back as
    /// `HubError.http` (no curl there, a socket or password file missing, a refused sign-in, no answer in time).
    public func checkTorrentServer() async throws -> String {
        struct R: Decodable { var version: String }
        return try await post("torrents/server/check", NoBody(), as: R.self).version
    }

    /// A card (`GET /torrents/proposals/:id`); nil once the hub no longer keeps it (7 days after it was made).
    public func torrentProposal(_ id: String) async throws -> TorrentProposalView? {
        do { return try await get(Self.torrentPath(id), as: TorrentProposalView.self) } catch HubError.http(status: 404, _) { return nil }
    }

    /// Start, Try again (Start once more) or Cancel on a card: the owner's own taps. The answer is the card as it is
    /// now: started, failed with Transmission's words, or cancelled.
    public func torrentProposalAct(_ id: String, _ what: TorrentButton) async throws -> TorrentProposalView {
        try await post(Self.torrentPath(id, what == .cancel ? "/cancel" : "/start"), NoBody(), as: TorrentProposalView.self)
    }
}
