import XCTest
@testable import EACore

/// Torrents (Torrents.swift, HubClient+Torrents.swift): the cases in packages/shared/test/torrent-cases.json, which
/// packages/shared's torrents.test.ts reads too, so every device words a card the same; the cards a reply carries in
/// the chat, the stream and the answer; and the routes the owner's taps and Settings call. Made-up names: debian and
/// ubuntu images, a machine called nas01.
final class TorrentsTests: XCTestCase {
    private struct Cases: Decodable {
        struct Bytes: Decodable { var n: Double; var words: String }
        struct Duration: Decodable { var seconds: Double; var words: String }
        struct Size: Decodable { var size: Double?; var files: Int?; var line: String }
        struct Progress: Decodable { var name: String; var progress: TorrentProgress; var line: String }
        struct FaceCase: Decodable {
            struct View: Decodable { var state: String?; var error: String?; var progress: TorrentProgress? }
            struct Bar: Decodable { var percent: Double; var done: Bool }
            var name: String
            var view: View?
            var stored: String?
            var line: String
            var error: String?
            var showFacts: Bool
            var buttons: [String]
            var bar: Bar?
            var moving: Bool
        }
        var bytes: [Bytes]
        var durations: [Duration]
        var sizes: [Size]
        var progress: [Progress]
        var faces: [FaceCase]
    }

    private func load() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }   // EACoreTests, Tests, EACore, Packages, apple: the repository
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: root.appendingPathComponent("packages/shared/test/torrent-cases.json")))
    }

    /// A card with the shared test's defaults, changed as a case says.
    private func card(_ v: Cases.FaceCase.View) -> TorrentProposalView {
        TorrentProposalView(id: "c1", name: "debian.iso", size: 1, files: 1, source: "the link you gave", info_hash: String(repeating: "a", count: 40), machine: "nas01",
                            state: v.state ?? "proposed", error: v.error, progress: v.progress, expires_at: "2026-12-06T12:00:00Z")
    }

    // MARK: the shared cases

    func testSizesTimesAndProgressInTheWordsEveryDeviceUses() throws {
        let c = try load()
        XCTAssertFalse(c.bytes.isEmpty)
        for b in c.bytes { XCTAssertEqual(Torrents.bytes(b.n), b.words, "\(b.n)") }
        for d in c.durations { XCTAssertEqual(Torrents.duration(d.seconds), d.words, "\(d.seconds)") }
        for s in c.sizes { XCTAssertEqual(Torrents.sizeLine(size: s.size, files: s.files), s.line, "\(String(describing: s.size)) \(String(describing: s.files))") }
        for p in c.progress { XCTAssertEqual(Torrents.progressLine(p.progress), p.line, p.name) }
    }

    func testACardsFaceForEachStateTheSameOnEveryDevice() throws {
        let c = try load()
        XCTAssertFalse(c.faces.isEmpty)
        for f in c.faces {
            let face = Torrents.face(f.view.map(card), stored: f.stored)
            XCTAssertEqual(face.line, f.line, f.name)
            XCTAssertEqual(face.error, f.error, f.name)
            XCTAssertEqual(face.showFacts, f.showFacts, f.name)
            XCTAssertEqual(face.buttons.map(\.rawValue), f.buttons, f.name)
            XCTAssertEqual(face.progress, f.bar.map { Torrents.Bar(percent: $0.percent, done: $0.done) }, f.name)
            XCTAssertEqual(face.moving, f.moving, f.name)
        }
    }

    func testTheWordsAndButtonsAreTheSharedOnesWithoutDashes() {
        XCTAssertEqual(TorrentButton.allCases.map(\.label), ["Start", "Cancel", "Try again"])
        XCTAssertEqual(Torrents.Texts.title, "Torrent")
        // The card never says it started before it did.
        XCTAssertTrue(Torrents.Texts.notStarted.contains("until you tap Start"))
        XCTAssertTrue(Torrents.Texts.replyNote.contains("until you tap Start"))
        let all = [Torrents.Texts.title, Torrents.Texts.notStarted, Torrents.Texts.cancelled, Torrents.Texts.expired, Torrents.Texts.goneStarted,
                   Torrents.Texts.gone, Torrents.Texts.failed, Torrents.Texts.sizeUnknown, Torrents.Texts.from, Torrents.Texts.size, Torrents.Texts.server,
                   Torrents.Texts.replyNote]
        for t in all { XCTAssertNil(t.range(of: "[\u{2013}\u{2014}]", options: .regularExpression), t) }
        XCTAssertEqual(Torrents.sizeLine(TorrentProposalView(id: "c", name: "ubuntu.iso", size: 4_000_000_000, files: 12, source: "releases.ubuntu.com", machine: "nas01")),
                       "4 GB in 12 files")
    }

    // MARK: the chat

    func testTheChatKeepsTheCardsOnTheirReplyAndTheWatchSeesThem() throws {
        let json = #"{"session_id":"watch-1","title":"Debian","task_type":"auto","created_at":"2026-12-05T10:00:00Z","last_at":"2026-12-05T10:00:00Z","messages":[{"role":"user","content":"Get me the Debian netinst torrent"},{"role":"assistant","content":"Here it is. Nothing downloads until you tap Start on the card below.","torrent_proposals":[{"id":"t1","state":"started"},{"id":"t2"}]}]}"#
        let s = try JSONCoding.decode(AISession.self, from: Data(json.utf8))
        XCTAssertEqual(s.messages.last?.torrent_proposals, [ChatTorrent(id: "t1", state: "started"), ChatTorrent(id: "t2")])
        XCTAssertNil(s.messages.first?.torrent_proposals)
        XCTAssertEqual(ChatTurn.turns(of: s).first?.torrents, [ChatTorrent(id: "t1", state: "started"), ChatTorrent(id: "t2")])
        // A turn the Watch kept before torrents still reads.
        let old = Data(#"[{"id":"X","q":"hi","a":"hello"}]"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode([ChatTurn].self, from: old).first?.torrents, nil)
    }

    func testTheStreamSendsEachCardAndTheAnswerCarriesThemAll() throws {
        XCTAssertEqual(HubClient.chatEvent(SSEMessage(event: "torrent_proposal", data: #"{"id":"t1"}"#)), .torrentProposal("t1"))
        XCTAssertNil(HubClient.chatEvent(SSEMessage(event: "torrent_proposal", data: #"{"id":""}"#)), "no id: no card")
        XCTAssertNil(HubClient.chatEvent(SSEMessage(event: "torrent_proposal", data: "not json")))
        // An event this build does not know is still left out, not an error.
        XCTAssertNil(HubClient.chatEvent(SSEMessage(event: "something_newer", data: #"{"id":"x"}"#)))
        let done = #"{"reply":"Nothing downloads until you tap Start on the card below.","model":"m","backend":"local","redactions":0,"rules_applied":[],"torrent_proposals":[{"id":"t1"},{"id":"t2"}]}"#
        guard case .done(let d)? = HubClient.chatEvent(SSEMessage(event: "done", data: done)) else { return XCTFail("done did not decode") }
        XCTAssertEqual(d.torrent_proposals, [ChatTorrent(id: "t1"), ChatTorrent(id: "t2")])
        // A hub from before torrents sends none.
        let before = #"{"reply":"Hi","model":"m","backend":"local","redactions":0,"rules_applied":[]}"#
        guard case .done(let b)? = HubClient.chatEvent(SSEMessage(event: "done", data: before)) else { return XCTFail("done did not decode") }
        XCTAssertNil(b.torrent_proposals)
    }

    func testACardDecodesWithItsProgressAndToleratesWhatIsMissing() throws {
        let json = #"{"id":"t1","name":"debian-13.2.0-amd64-netinst.iso","size":754974720,"files":1,"source":"cdimage.debian.org","info_hash":"0123456789abcdef0123456789abcdef01234567","machine":"nas01","state":"started","progress":{"state":"downloading","percent":42.3,"size":754974720,"rate_down":5200000,"eta_s":720,"peers":12},"expires_at":"2026-12-06T10:00:00.000Z"}"#
        let v = try JSONCoding.decode(TorrentProposalView.self, from: Data(json.utf8))
        XCTAssertEqual(v.progress?.peers, 12)
        XCTAssertEqual(Torrents.face(v).line, "Downloading: 42.3% of 755 MB, 5.2 MB/s, about 12 minutes left.")
        XCTAssertEqual(Torrents.face(v).progress, Torrents.Bar(percent: 42.3, done: false))
        XCTAssertTrue(Torrents.face(v).moving)
        // A magnet link without a size: null size and files.
        let magnet = try JSONCoding.decode(TorrentProposalView.self, from: Data(#"{"id":"t2","name":"Torrent 01234567","size":null,"files":null,"source":"a magnet link from the assistant","info_hash":"0123456789abcdef0123456789abcdef01234567","machine":"nas01","state":"proposed","expires_at":""}"#.utf8))
        XCTAssertEqual(Torrents.sizeLine(magnet), "Size shown once it starts")
        XCTAssertEqual(Torrents.face(magnet).buttons, [.start, .cancel])
    }

    // MARK: the routes

    func testTheOwnersTapsCallTheCardsRoutes() async throws {
        let t = FakeTransport()
        let started = #"{"id":"t1","name":"ubuntu-24.04.3-desktop-amd64.iso","size":6000000000,"files":1,"source":"releases.ubuntu.com","info_hash":"a","machine":"nas01","state":"started","progress":{"state":"metadata","percent":0},"expires_at":""}"#
        let failed = #"{"id":"t1","name":"ubuntu-24.04.3-desktop-amd64.iso","size":6000000000,"files":1,"source":"releases.ubuntu.com","info_hash":"a","machine":"nas01","state":"failed","error":"Transmission on nas01 refused the user name or password.","expires_at":""}"#
        let cancelled = #"{"id":"t1","name":"ubuntu-24.04.3-desktop-amd64.iso","size":6000000000,"files":1,"source":"releases.ubuntu.com","info_hash":"a","machine":"nas01","state":"cancelled","expires_at":""}"#
        t.responses = [(200, Data(failed.utf8)), (200, Data(started.utf8)), (200, Data(cancelled.utf8)), (404, Data(#"{"error":"This torrent card is not kept any more."}"#.utf8))]
        let c = HubClient(transport: t)
        let f = try await c.torrentProposalAct("t1", .start)
        XCTAssertEqual(Torrents.face(f).error, "Transmission on nas01 refused the user name or password.")
        XCTAssertEqual(Torrents.face(f).buttons, [.retry, .cancel])
        let s = try await c.torrentProposalAct("t1", .retry)
        XCTAssertEqual(Torrents.face(s).line, "Getting the file list from people sharing it.")
        let x = try await c.torrentProposalAct("t1", .cancel)
        XCTAssertEqual(x.state, "cancelled")
        let gone = try await c.torrentProposal("t1")
        XCTAssertNil(gone, "no longer kept: nil, not an error")
        XCTAssertEqual(Torrents.face(gone, stored: "started").line, "Started. This card is no longer kept.")
        XCTAssertEqual(t.calls.map { "\($0.method) \($0.path)" },
                       ["POST torrents/proposals/t1/start", "POST torrents/proposals/t1/start", "POST torrents/proposals/t1/cancel", "GET torrents/proposals/t1"])
    }

    func testSettingsReadsSavesChecksAndRemovesTheTorrentServer() async throws {
        let t = FakeTransport()
        t.responses = [
            (200, Data(#"{"server":null,"machines":["nas01","server"],"default_address":"http://127.0.0.1:9091/transmission/rpc"}"#.utf8)),
            (200, Data(#"{"server":{"machine":"nas01","address":"/run/transmission.sock","user":"robin","password_file":"~/.config/transmission/password"}}"#.utf8)),
            (200, Data(#"{"version":"4.0.6 (38c164933e)"}"#.utf8)),
            (503, Data(#"{"error":"Transmission is not answering on nas01 at /run/transmission.sock."}"#.utf8)),
            (200, Data(#"{"server":null}"#.utf8)),
        ]
        let c = HubClient(transport: t)
        let setup = try await c.torrentServer()
        XCTAssertNil(setup.server)
        XCTAssertEqual(setup.machines, ["nas01", "server"])
        XCTAssertEqual(setup.default_address, "http://127.0.0.1:9091/transmission/rpc")
        let saved = try await c.setTorrentServer(TorrentServer(machine: "nas01", address: "/run/transmission.sock", user: "robin", password_file: "~/.config/transmission/password"))
        XCTAssertEqual(saved?.password_file, "~/.config/transmission/password")
        let version = try await c.checkTorrentServer()
        XCTAssertEqual(version, "4.0.6 (38c164933e)")
        do {
            _ = try await c.checkTorrentServer()
            XCTFail("a server that does not answer is an error")
        } catch HubError.http(let status, let message) {
            XCTAssertEqual(status, 503)
            XCTAssertEqual(message, "Transmission is not answering on nas01 at /run/transmission.sock.")
        }
        try await c.removeTorrentServer()
        XCTAssertEqual(t.calls.map { "\($0.method) \($0.path)" },
                       ["GET torrents/server", "PUT torrents/server", "POST torrents/server/check", "POST torrents/server/check", "DELETE torrents/server"])
        // The password is given one way only: the item is not sent with a file.
        let body = try XCTUnwrap(t.calls[1].body)
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(sent["machine"] as? String, "nas01")
        XCTAssertEqual(sent["address"] as? String, "/run/transmission.sock")
        XCTAssertEqual(sent["user"] as? String, "robin")
        XCTAssertNil(sent["password_item"])
    }
}
