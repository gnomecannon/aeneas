import Foundation

// Torrents (since 2026-12-05, CONTRACT.md Tech: torrents, and AI, Torrents from the assistant; module `homelab`): a
// torrent the assistant found is shown as a card under its reply, and only the owner's tap on Start adds it to their own
// Transmission. What the card says is packages/shared `torrents.ts`, ported here word for word, and both sides read
// packages/shared/test/torrent-cases.json, so every device words a card the same.

/// A started torrent as Transmission has it now. `state`: downloading, metadata (a magnet link still getting its file
/// list), done, paused, checking, queued, error, removed (no longer in Transmission) or unreachable (the torrent server
/// did not answer). Kept as the hub's word, so a state from a newer hub still shows (as not answering, with its words).
public struct TorrentProgress: Decodable, Equatable, Sendable {
    public var state: String
    /// 0 to 100, one decimal.
    public var percent: Double
    /// Bytes it downloads in all (what was chosen of it).
    public var size: Double?
    /// Bytes a second.
    public var rate_down: Double?
    /// Seconds left, when Transmission can tell.
    public var eta_s: Double?
    public var peers: Int?
    /// Transmission's words for its error, or why the server did not answer.
    public var error: String?

    public init(state: String, percent: Double, size: Double? = nil, rate_down: Double? = nil, eta_s: Double? = nil, peers: Int? = nil, error: String? = nil) {
        self.state = state; self.percent = percent; self.size = size; self.rate_down = rate_down; self.eta_s = eta_s; self.peers = peers; self.error = error
    }

    private enum CodingKeys: String, CodingKey { case state, percent, size, rate_down, eta_s, peers, error }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = (try? c.decodeIfPresent(String.self, forKey: .state)) ?? "unreachable"
        percent = (try? c.decodeIfPresent(Double.self, forKey: .percent)) ?? 0
        size = try? c.decodeIfPresent(Double.self, forKey: .size)
        rate_down = try? c.decodeIfPresent(Double.self, forKey: .rate_down)
        eta_s = try? c.decodeIfPresent(Double.self, forKey: .eta_s)
        peers = try? c.decodeIfPresent(Int.self, forKey: .peers)
        error = try? c.decodeIfPresent(String.self, forKey: .error)
    }
}

/// A card as the chat shows it (`GET /torrents/proposals/:id`). `state`: proposed (Start, Cancel), started (with
/// `progress`), cancelled, expired (24 hours went by) or failed (`error`; Try again, Cancel).
public struct TorrentProposalView: Decodable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    /// Bytes in all; nil when the link does not say (a magnet link without a size).
    public var size: Double?
    /// How many files; nil when the link does not say.
    public var files: Int?
    /// Where it came from: the host of a .torrent link, "the link you gave", the page it was found on, or "a magnet
    /// link from the assistant".
    public var source: String
    public var info_hash: String
    /// The torrent server's machine.
    public var machine: String
    public var state: String
    public var error: String?
    public var progress: TorrentProgress?
    public var expires_at: String

    public init(id: String, name: String, size: Double? = nil, files: Int? = nil, source: String, info_hash: String = "", machine: String,
                state: String = "proposed", error: String? = nil, progress: TorrentProgress? = nil, expires_at: String = "") {
        self.id = id; self.name = name; self.size = size; self.files = files; self.source = source; self.info_hash = info_hash; self.machine = machine
        self.state = state; self.error = error; self.progress = progress; self.expires_at = expires_at
    }

    private enum CodingKeys: String, CodingKey { case id, name, size, files, source, info_hash, machine, state, error, progress, expires_at }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
        size = try? c.decodeIfPresent(Double.self, forKey: .size)
        files = try? c.decodeIfPresent(Int.self, forKey: .files)
        source = (try? c.decodeIfPresent(String.self, forKey: .source)) ?? ""
        info_hash = (try? c.decodeIfPresent(String.self, forKey: .info_hash)) ?? ""
        machine = (try? c.decodeIfPresent(String.self, forKey: .machine)) ?? ""
        state = (try? c.decodeIfPresent(String.self, forKey: .state)) ?? "proposed"
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        progress = try? c.decodeIfPresent(TorrentProgress.self, forKey: .progress)
        expires_at = (try? c.decodeIfPresent(String.self, forKey: .expires_at)) ?? ""
    }
}

/// What the chat keeps on the reply that showed torrents: each card's id, and how it ended once it did (`started` or
/// `cancelled`).
public struct ChatTorrent: Codable, Equatable, Sendable, Hashable {
    public var id: String
    public var state: String?
    public init(id: String, state: String? = nil) { self.id = id; self.state = state }
}

/// A card's buttons (`TORRENT_BUTTONS`). Try again sends Start once more.
public enum TorrentButton: String, Equatable, Sendable, CaseIterable {
    case start, cancel, retry

    public var label: String {
        switch self {
        case .start: return "Start"
        case .cancel: return "Cancel"
        case .retry: return "Try again"
        }
    }
}

/// The torrent server (`GET`, `PUT` and `DELETE /torrents/server`): the machine Transmission runs on (one in Machines,
/// Linux or Mac, or the hub's own), where it answers there (an RPC address, or a socket path starting with /), its user
/// name, and where its password is: a file on that machine, an item in the password manager, or none.
public struct TorrentServer: Codable, Equatable, Sendable {
    public var machine: String
    public var address: String
    public var user: String
    public var password_file: String?
    public var password_item: String?

    public init(machine: String, address: String, user: String = "", password_file: String? = nil, password_item: String? = nil) {
        self.machine = machine; self.address = address; self.user = user; self.password_file = password_file; self.password_item = password_item
    }
}

/// `GET /torrents/server`: the server (nil while none is set), the machines it can be on, and the address Transmission
/// answers on by default.
public struct TorrentServerSetup: Decodable, Equatable, Sendable {
    public var server: TorrentServer?
    public var machines: [String]
    public var default_address: String

    public init(server: TorrentServer?, machines: [String], default_address: String) {
        self.server = server; self.machines = machines; self.default_address = default_address
    }

    private enum CodingKeys: String, CodingKey { case server, machines, default_address }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        server = try? c.decodeIfPresent(TorrentServer.self, forKey: .server)
        machines = (try? c.decodeIfPresent([String].self, forKey: .machines)) ?? []
        default_address = (try? c.decodeIfPresent(String.self, forKey: .default_address)) ?? ""
    }
}

public enum Torrents {
    /// The card's words, the same on every device (`TORRENT_TEXTS`).
    public enum Texts {
        public static let title = "Torrent"
        public static let notStarted = "Nothing downloads until you tap Start."
        public static let cancelled = "Cancelled. Nothing was downloaded."
        public static let expired = "This card expired after 24 hours. Nothing was started."
        public static let goneStarted = "Started. This card is no longer kept."
        public static let gone = "This card is no longer kept. Nothing was started from it."
        public static let failed = "Not started."
        public static let sizeUnknown = "Size shown once it starts"
        public static let from = "From"
        public static let size = "Size"
        public static let server = "Downloads on"
        /// The reply under which a card shows, when the reply itself did not say it plainly.
        public static let replyNote = "Nothing downloads until you tap Start on the card below."
    }

    /// The card's progress bar: how far along, and whether it is done.
    public struct Bar: Equatable, Sendable {
        public var percent: Double
        public var done: Bool
        public init(percent: Double, done: Bool) { self.percent = percent; self.done = done }
    }

    /// What a card shows (`torrentFace`): its line, the hub's error, whether its facts (name, size, source) show, its
    /// buttons, the progress bar once started, and whether it asks the hub again in a few seconds (`moving`).
    public struct Face: Equatable, Sendable {
        public var line: String
        public var error: String?
        public var showFacts: Bool
        public var buttons: [TorrentButton]
        public var progress: Bar?
        public var moving: Bool
        public init(line: String, error: String? = nil, showFacts: Bool, buttons: [TorrentButton], progress: Bar? = nil, moving: Bool) {
            self.line = line; self.error = error; self.showFacts = showFacts; self.buttons = buttons; self.progress = progress; self.moving = moving
        }
    }

    /// How often a moving card asks the hub again, in seconds.
    public static let pollSeconds: Double = 5

    /// JavaScript's Math.round for the numbers here: halves go up.
    static func jsRound(_ x: Double) -> Double {
        guard x.isFinite else { return x }
        let f = x.rounded(.down)
        return x - f >= 0.5 ? f + 1 : f
    }

    /// A number as JavaScript's String() writes it, for the percents and counts on a card: 42.3, 25, 100.
    static func jsNumber(_ x: Double) -> String {
        if x.isFinite, x == x.rounded(), abs(x) < 1e15 { return String(Int64(x)) }
        return "\(x)"
    }

    /// Bytes in words: 3.9 GB, 850 MB, 12 KB, 300 bytes (powers of 1000, as disks and downloads say them).
    public static func bytes(_ n: Double) -> String {
        let units = ["bytes", "KB", "MB", "GB", "TB", "PB"]
        var v = max(0, n)
        var i = 0
        while v >= 999.5 && i < units.count - 1 { v /= 1000; i += 1 }
        if i == 0 {
            let r = jsRound(v)
            return "\(jsNumber(r)) \(r == 1 ? "byte" : "bytes")"
        }
        // One decimal below 100, as String(Math.round(v * 10) / 10) writes it: 12.3, 4, 99.9.
        let shown: String
        if v >= 99.95 {
            shown = jsNumber(jsRound(v))
        } else {
            let tenths = Int(jsRound(v * 10))
            shown = tenths % 10 == 0 ? String(tenths / 10) : "\(tenths / 10).\(tenths % 10)"
        }
        return "\(shown) \(units[i])"
    }

    /// Seconds in words: under a minute, 12 minutes, 3 hours 10 minutes, 2 days.
    public static func duration(_ s: Double) -> String {
        // Held under a far bound so a wild estimate cannot overflow the whole seconds.
        let sec = Int(min(max(0, jsRound(s)), 1e12))
        if sec < 60 { return "under a minute" }
        func plural(_ n: Int, _ w: String) -> String { "\(n) \(w)\(n == 1 ? "" : "s")" }
        if sec < 3600 {
            let m = Int(jsRound(Double(sec) / 60))
            return plural(m == 60 ? 59 : m, "minute")
        }
        if sec < 86400 {
            let h = sec / 3600
            let m = Int(jsRound(Double(sec % 3600) / 60))
            return m == 0 || m == 60 ? plural(m == 60 ? h + 1 : h, "hour") : "\(plural(h, "hour")) \(plural(m, "minute"))"
        }
        return plural(Int(jsRound(Double(sec) / 86400)), "day")
    }

    /// The card's size line: "3.9 GB", "3.9 GB in 12 files", or that it shows once it starts.
    public static func sizeLine(size: Double?, files: Int?) -> String {
        guard let size else { return Texts.sizeUnknown }
        if let files, files > 1 { return "\(bytes(size)) in \(files) files" }
        return bytes(size)
    }

    public static func sizeLine(_ v: TorrentProposalView) -> String { sizeLine(size: v.size, files: v.files) }

    /// A started torrent's line: "Downloading: 42% of 3.9 GB, 5.2 MB/s, about 12 minutes left."
    public static func progressLine(_ p: TorrentProgress) -> String {
        // A size or speed of 0 says nothing, as in the TypeScript, where 0 is not written.
        let of = p.size.map { $0 != 0 ? " of \(bytes($0))" : "" } ?? ""
        let pct = "\(jsNumber(p.percent))%"
        switch p.state {
        case "downloading":
            let rate = p.rate_down.map { $0 != 0 ? ", \(bytes($0))/s" : "" } ?? ""
            // Under a minute is said without "about", which reads oddly before it.
            let left = p.eta_s.map { $0 < 60 ? ", under a minute left" : ", about \(duration($0)) left" } ?? ""
            return "Downloading: \(pct)\(of)\(rate)\(left)."
        case "metadata": return "Getting the file list from people sharing it."
        case "done":
            if let s = p.size, s != 0 { return "Done: \(bytes(s)) downloaded." }
            return "Done."
        case "paused": return "Paused at \(pct)\(of)."
        case "checking": return "Checking its files: \(pct)."
        case "queued": return "Waiting its turn: \(pct)\(of)."
        case "error": return "Stopped by a problem: \(p.error ?? "Transmission reports an error.")"
        case "removed": return "Not on the torrent server any more."
        default: return p.error ?? "The torrent server is not answering."
        }
    }

    /// What a card shows. `view` nil: the hub no longer keeps it (7 days), and the chat's `stored` end says how it
    /// ended. `moving`: the card asks the hub again in a few seconds (while it downloads, gets its file list, checks or
    /// waits its turn).
    public static func face(_ view: TorrentProposalView?, stored: String? = nil) -> Face {
        guard let v = view else {
            let line = stored == "started" ? Texts.goneStarted : stored == "cancelled" ? Texts.cancelled : Texts.gone
            return Face(line: line, showFacts: false, buttons: [], moving: false)
        }
        switch v.state {
        case "proposed": return Face(line: Texts.notStarted, showFacts: true, buttons: [.start, .cancel], moving: false)
        case "expired": return Face(line: Texts.expired, showFacts: true, buttons: [], moving: false)
        case "cancelled": return Face(line: Texts.cancelled, showFacts: true, buttons: [], moving: false)
        case "failed": return Face(line: Texts.failed, error: v.error ?? "Transmission did not take it.", showFacts: true, buttons: [.retry, .cancel], moving: false)
        default:
            let p = v.progress ?? TorrentProgress(state: "unreachable", percent: 0)
            let live = ["downloading", "metadata", "checking", "queued"].contains(p.state)
            let bar = ["removed", "unreachable", "metadata"].contains(p.state) ? nil : Bar(percent: p.percent, done: p.state == "done")
            return Face(line: progressLine(p), showFacts: true, buttons: [], progress: bar, moving: live)
        }
    }
}
