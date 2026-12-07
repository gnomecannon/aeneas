import Foundation

/// Instant actions (CONTRACT.md section 2, `instant_action`, and section 3, Tech: instant actions; module `homelab`): a
/// button that runs one command the owner saved, on one of their machines, after a slide. The rules and words are
/// packages/shared `instantActions.ts`, and both sides read packages/shared/test/instant-action-cases.json, so every
/// device refuses the same commands and words a run the same.
///
/// A command runs only in the exact form the owner approved, and the hub alone keeps that approval: the display fields
/// read here (`approved_at` and the rest) are copies the hub writes and puts back whenever anyone else writes them.
public enum InstantActions {
    /// How long each text may be, and the time limit's range and default, in seconds.
    public enum Limits {
        public static let title = 60
        public static let host = 100
        public static let command = 16_000
        public static let rollback = 2_000
        /// The name of the password manager item whose password sudo gets (`sudo_item`).
        public static let sudoItem = 200
        public static let timeoutMin = 5
        public static let timeoutMax = 3_600
        public static let timeoutDefault = 600
    }

    /// `default` is the machine's own shell (PowerShell on Windows, the login shell elsewhere), as the assistant's
    /// commands run.
    public enum Shell: String, CaseIterable, Codable, Sendable, Identifiable {
        case `default`, bash, python
        public var id: String { rawValue }
    }

    /// The icons a button may have, each drawn with an SF Symbol.
    public enum Icon: String, CaseIterable, Codable, Sendable, Identifiable {
        case bolt, power, play, stop, restart, trash, shield, terminal
        public var id: String { rawValue }

        /// The SF Symbol it is drawn with. Base names: the bottom bar asks for the filled variant where there is one.
        public var symbol: String {
            switch self {
            case .bolt: return "bolt"
            case .power: return "power"
            case .play: return "play"
            case .stop: return "stop"
            case .restart: return "arrow.clockwise"
            case .trash: return "trash"
            case .shield: return "shield"
            case .terminal: return "terminal"
            }
        }

        /// Its name in the editor's picker.
        public var label: String {
            switch self {
            case .bolt: return "Bolt"
            case .power: return "Power"
            case .play: return "Play"
            case .stop: return "Stop"
            case .restart: return "Restart"
            case .trash: return "Trash"
            case .shield: return "Shield"
            case .terminal: return "Terminal"
            }
        }
    }

    /// A button's color (the field `color`): the theme's accent, or one of its status colors (problem, needs a look,
    /// fine).
    public enum Tint: String, CaseIterable, Codable, Sendable, Identifiable {
        case accent, danger, warn, ok
        public var id: String { rawValue }

        public var label: String {
            switch self {
            case .accent: return "Accent"
            case .danger: return "Red"
            case .warn: return "Amber"
            case .ok: return "Green"
            }
        }
    }

    public enum Risk: String, Codable, Sendable { case low, medium, high }

    public enum RunState: String, Codable, Sendable { case running, done, failed, interrupted }

    /// Why a run was refused until the owner saves the action again with the slide (409 `needs_approval`).
    public enum NeedsApproval: String, Codable, Sendable { case never, changed, machine_changed }

    /// The shells each kind of machine offers: Windows has no bash to rely on.
    public static let shellsByOS: [String: [Shell]] = [
        "linux": [.default, .bash, .python],
        "macos": [.default, .bash, .python],
        "windows": [.default, .python],
    ]

    /// The shells a machine with this OS offers; none for an OS the hub does not run commands on.
    public static func shells(for os: String?) -> [Shell] { os.flatMap { shellsByOS[$0] } ?? [] }

    public static func shellAllowed(_ shell: Shell, os: String?) -> Bool { shells(for: os).contains(shell) }

    /// A shell's name in the editor's picker and the sheet: the default one is named for what it is on that machine.
    public static func shellLabel(_ shell: Shell, os: String?) -> String {
        switch shell {
        case .bash: return "Bash"
        case .python: return "Python"
        case .default: return os == "windows" ? "PowerShell" : "Default shell"
        }
    }

    // MARK: running as root

    /// Why an action cannot run as root with this shell on a machine of this OS, or nil when it can (`as_root`, since
    /// 2026-12-07): through sudo, on Linux and macOS, with Bash or Python, whose script goes on standard input.
    public static func rootProblem(_ shell: Shell, os: String?) -> String? {
        if os == "windows" { return "Run as root is for Linux and Mac machines. On Windows, an administrator's SSH session already runs as administrator." }
        if !rootOffered(os) { return "Run as root is for Linux and Mac machines." }
        if shell != .bash && shell != .python { return rootShellProblem }
        return nil
    }

    static let rootShellProblem = "Run as root runs Bash or Python. Choose one of them as the shell."

    /// Whether a machine of this OS can run actions as root at all: the editor shows the switch only then.
    public static func rootOffered(_ os: String?) -> Bool { os == "linux" || os == "macos" }

    /// The line the sheet and the assistant's card show for an `as_root` action: "Runs as root, with the sudo password
    /// from Storage sudo." or "Runs as root. sudo must ask no password on nas." Nil when it does not run as root.
    public static func rootLine(asRoot: Bool, sudoItem: String?, host: String?) -> String? {
        guard asRoot else { return nil }
        let item = sudoItem.map(trimmed) ?? ""
        if !item.isEmpty { return "Runs as root, with the sudo password from \(item)." }
        return "Runs as root. sudo must ask no password on \(host.flatMap { $0.isEmpty ? nil : $0 } ?? "its machine")."
    }

    // MARK: what a command, a rollback, a title or a machine name may hold

    public struct TextIssue: Equatable, Sendable {
        public enum Kind: String, Sendable { case control, invisible, secret }
        public var kind: Kind
        /// The character, as `U+202E`, for a control or invisible one.
        public var char: String?
        /// What a secret looks like ("an AWS access key").
        public var looksLike: String?
        public init(kind: Kind, char: String? = nil, looksLike: String? = nil) { self.kind = kind; self.char = char; self.looksLike = looksLike }
    }

    /// The fields the messages name.
    public enum Field: String, Sendable {
        case title, machineName = "machine name", command, rollback, sudoItem = "sudo password item"
        /// Only the editor names these: the hub's messages never do.
        case shell, timeLimit = "time limit", asRoot = "run as root"
    }

    /// Control characters but line feed and tab: C0, DEL and C1. A pasted `\r\n` is turned into `\n` before saving.
    static func isControl(_ v: UInt32, lines: Bool) -> Bool {
        if lines && (v == 0x0A || v == 0x09) { return false }
        return v <= 0x1F || (0x7F...0x9F).contains(v)
    }

    /// Characters that do not show but change what text says: zero-width ones and the bidirectional controls. Text
    /// that reads one way and runs another is the trick they allow, so a command holding one is refused, not shown.
    static func isInvisible(_ v: UInt32) -> Bool {
        v == 0x061C || (0x200B...0x200F).contains(v) || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) || v == 0xFEFF
    }

    /// `{{secret:Item}}` or `{{secret:Item/field}}`: filled from the password manager only when the command runs.
    static let secretRef = try! NSRegularExpression(pattern: #"\{\{\s*secret:([^{}]+?)\s*\}\}"#)

    /// Secrets typed in as they are, by shapes that are surely one (the shared `INSTANT_SECRET_PATTERNS`). JavaScript's
    /// `\b` is spelled out as ASCII word characters on either side, so both sides draw the line in the same place.
    static let secretPatterns: [(looksLike: String, pattern: NSRegularExpression)] = [
        ("a private key", #"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"#),
        ("an AWS access key", #"(?<![A-Za-z0-9_])AKIA[0-9A-Z]{16}(?![A-Za-z0-9_])"#),
        ("an API key", #"(?<![A-Za-z0-9_])sk-(?!ssh-|ecdsa-)(?=[A-Za-z0-9_\-]*[0-9])[A-Za-z0-9_\-]{20,}"#),
        ("a GitHub token", #"(?<![A-Za-z0-9_])(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}"#),
        ("a Slack token", #"(?<![A-Za-z0-9_])xox[a-z]-(?=[A-Za-z0-9\-]*[0-9])[A-Za-z0-9\-]{10,}"#),
        ("a bearer token", #"(?<![A-Za-z0-9_])[Bb][Ee][Aa][Rr][Ee][Rr]\s+(?=[A-Za-z0-9._~+/=\-]*[0-9])(?=[A-Za-z0-9._~+/=\-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9._~+/=\-]{19,}"#),
    ].map { ($0.0, try! NSRegularExpression(pattern: $0.1)) }

    /// A character as the messages name it: `U+202E`.
    static func code(_ v: UInt32) -> String {
        let hex = String(v, radix: 16, uppercase: true)
        return "U+" + String(repeating: "0", count: max(0, 4 - hex.count)) + hex
    }

    /// What is wrong with a text, or nil. `lines`: line breaks and tabs are allowed (a command, a rollback), else the
    /// text is one line (a title, a machine name). `secrets`: literal secrets are refused, `{{secret:Name}}` is fine.
    /// Control characters are named before invisible ones, and both before a secret.
    public static func textIssue(_ text: String, lines: Bool, secrets: Bool) -> TextIssue? {
        if let c = text.unicodeScalars.first(where: { isControl($0.value, lines: lines) }) { return TextIssue(kind: .control, char: code(c.value)) }
        if let c = text.unicodeScalars.first(where: { isInvisible($0.value) }) { return TextIssue(kind: .invisible, char: code(c.value)) }
        if secrets {
            let ns = text as NSString
            let bare = secretRef.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: ns.length), withTemplate: "")
            let range = NSRange(location: 0, length: (bare as NSString).length)
            for s in secretPatterns where s.pattern.firstMatch(in: bare, range: range) != nil {
                return TextIssue(kind: .secret, looksLike: s.looksLike)
            }
        }
        return nil
    }

    /// The message the hub refuses with (422) and the editor shows under the field.
    public static func issueMessage(_ field: Field, _ issue: TextIssue) -> String {
        let the = "The \(field.rawValue)"
        switch issue.kind {
        case .control:
            return field == .command || field == .rollback
                ? "\(the) has a control character (\(issue.char ?? "")). Only line breaks and tabs may be in it."
                : "\(the) has a line break or control character (\(issue.char ?? "")). Keep it to one line."
        case .invisible:
            return "\(the) has a character that does not show (\(issue.char ?? "")) and can hide what it says. Take it out."
        case .secret:
            return "\(the) holds what looks like \(issue.looksLike ?? "a secret"). Keep it in your password manager and write {{secret:Name}} in its place."
        }
    }

    /// The first problem with a command, as the hub would refuse it, or nil: the editor says it before it sends.
    /// Lengths are counted as JavaScript counts them (UTF-16), as the hub does.
    public static func commandProblem(_ command: String) -> String? {
        if Self.trimmed(command).isEmpty { return "The command is empty." }
        if command.utf16.count > Limits.command { return "The command is longer than 16,000 characters." }
        return textIssue(command, lines: true, secrets: true).map { issueMessage(.command, $0) }
    }

    /// What the editor says under each field before anything is sent, keyed by field; empty when the hub would take it.
    /// The machine's OS (from `GET /instant-actions/hosts`) says which shells it offers, and whether it runs anything as
    /// root; nil when it is not known, and then only the shell is checked for running as root.
    public static func problems(title: String, host: String, shell: Shell, command: String, timeoutS: Int, rollback: String, os: String?,
                                asRoot: Bool = false, sudoItem: String = "") -> [Field: String] {
        var out: [Field: String] = [:]
        let t = trimmed(title)
        if t.isEmpty { out[.title] = "Give it a title." }
        else if t.utf16.count > Limits.title { out[.title] = "The title is longer than 60 characters." }
        else if let i = textIssue(t, lines: false, secrets: false) { out[.title] = issueMessage(.title, i) }
        let h = hostKey(host)
        if h.isEmpty { out[.machineName] = "Choose a machine." }
        else if h.utf16.count > Limits.host { out[.machineName] = "The machine's name is longer than 100 characters." }
        else if let i = textIssue(h, lines: false, secrets: false) { out[.machineName] = issueMessage(.machineName, i) }
        else if h.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) }) { out[.machineName] = "A machine's name has no spaces." }
        if !h.isEmpty, let os, !shellAllowed(shell, os: os) { out[.shell] = "\(h) does not offer \(shellLabel(shell, os: os)). Choose another shell." }
        if let p = commandProblem(command) { out[.command] = p }
        if rollback.utf16.count > Limits.rollback { out[.rollback] = "The rollback is longer than 2,000 characters." }
        else if let i = textIssue(rollback, lines: true, secrets: true) { out[.rollback] = issueMessage(.rollback, i) }
        if !(Limits.timeoutMin...Limits.timeoutMax).contains(timeoutS) { out[.timeLimit] = "The time limit is from 5 seconds to 1 hour." }
        if asRoot {
            if let p = os.map({ rootProblem(shell, os: $0) }) ?? (shell == .default ? rootShellProblem : nil) { out[.asRoot] = p }
            let item = trimmed(sudoItem)
            if item.utf16.count > Limits.sudoItem { out[.sudoItem] = "The sudo password item is longer than 200 characters." }
            else if let i = textIssue(item, lines: false, secrets: true) { out[.sudoItem] = issueMessage(.sudoItem, i) }
        }
        return out
    }

    /// Text pasted from Windows or a web page: `\r\n` and a lone `\r` become `\n`, which the hub takes.
    public static func normalizedLines(_ text: String) -> String {
        text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    }

    /// Trimmed as JavaScript's `trim` does, which takes a byte order mark at either end too.
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: Self.trimSet) }
    private static let trimSet = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))

    /// A machine's name as the hub stores it: trimmed and lowercased.
    public static func hostKey(_ s: String) -> String { trimmed(s).lowercased() }

    // MARK: approval

    /// The fields the approval covers (with the action's id and its machine's identity): changing one takes it away.
    public static let approvalFields = ["host", "shell", "command", "timeout_s", "as_root", "sudo_item"]

    /// A field the approval covers, as the hub stores it: a machine name trimmed and lowercased, the defaults filled in,
    /// running as root only when it is `true`, and the sudo password item trimmed ("" for none).
    static func approvalValue(_ key: String, _ v: JSONValue?) -> JSONValue? {
        let given = v.flatMap { $0.isNull ? nil : $0 }
        switch key {
        case "host": return given?.stringValue.map { .string(hostKey($0)) } ?? given
        case "shell": return given ?? .string(Shell.default.rawValue)
        case "timeout_s": return given ?? .number(Double(Limits.timeoutDefault))
        case "as_root": return .bool(given == .bool(true))
        case "sudo_item": return .string(given?.stringValue.map(trimmed) ?? "")
        default: return given
        }
    }

    /// Whether writing `patch` over `stored` changes what the owner approved, so the action has to be saved with the
    /// slide again before it runs: the editor says so before the owner sends it.
    public static func clearsApproval(stored: [String: JSONValue], patch: [String: JSONValue]) -> Bool {
        approvalFields.contains { k in patch.keys.contains(k) && approvalValue(k, patch[k]) != approvalValue(k, stored[k]) }
    }

    /// Whether the hub shows it as saved for running (its display copy; the hub decides at run time).
    public static func approved(_ fields: [String: JSONValue]) -> Bool {
        if case .string(let s) = fields["approved_at"] { return !s.isEmpty }
        return false
    }

    /// The fields only the hub writes. Save as draft leaves them out.
    public static let hubFields: Set<String> = ["approved_at", "approved_on", "risk", "reads_only", "last_run"]

    // MARK: an action

    /// The last run, as a display copy on the action (the hub writes it; never the output, which stays on the hub).
    public struct LastRun: Equatable, Sendable {
        public var id: String
        public var at: String
        public var state: RunState
        public var exitCode: Int?
        public var ms: Int?
        public var timedOut: Bool?
        /// Ran on the hub's own machine: an exit code of 255 is then the command's own, not SSH failing to reach it.
        public var local: Bool?

        public init(id: String, at: String, state: RunState, exitCode: Int?, ms: Int? = nil, timedOut: Bool? = nil, local: Bool? = nil) {
            self.id = id; self.at = at; self.state = state; self.exitCode = exitCode; self.ms = ms; self.timedOut = timedOut; self.local = local
        }

        /// From the stored value, or nil when it does not read as one (a value from a newer hub).
        public init?(_ v: JSONValue?) {
            guard let o = v?.objectValue,
                  let id = o["id"]?.stringValue, (1...100).contains(id.utf16.count),
                  let at = o["at"]?.stringValue, (10...40).contains(at.utf16.count),
                  let state = o["state"]?.stringValue.flatMap(RunState.init(rawValue:)),
                  let code = o["exit_code"] else { return nil }
            switch code {
            case .null: exitCode = nil
            case .number(let n) where n.rounded() == n: exitCode = Int(n)
            default: return nil
            }
            self.id = id; self.at = at; self.state = state
            switch o["ms"] {
            case nil: ms = nil
            case .number(let n)? where n.rounded() == n && n >= 0: ms = Int(n)
            default: return nil
            }
            switch o["timed_out"] {
            case nil: timedOut = nil
            case .bool(let b)?: timedOut = b
            default: return nil
            }
            switch o["local"] {
            case nil: local = nil
            case .bool(let b)?: local = b
            default: return nil
            }
        }
    }

    /// An action from an item's fields as stored, or nil without a title, machine or command. A field that does not
    /// read (a value from a newer hub) falls back to its default or is left out, rather than the button disappearing.
    public struct Action: Equatable, Sendable {
        public var title: String
        public var host: String
        public var shell: Shell
        public var command: String
        public var timeoutS: Int
        /// Runs as root through sudo (Linux and macOS, Bash or Python; `rootProblem`).
        public var asRoot: Bool
        /// With `asRoot` only: the password manager item whose password sudo gets, trimmed. Nil: sudo asks none.
        public var sudoItem: String?
        public var rollback: String?
        public var icon: Icon
        public var color: Tint
        /// Who wrote it last: `owner`, or `assistant` (save_instant_action).
        public var source: String
        public var sourceSession: String?
        public var approvedAt: String?
        /// The name of the device the owner saved it on.
        public var approvedOn: String?
        public var risk: Risk?
        public var readsOnly: Bool?
        public var lastRun: LastRun?

        public var approved: Bool { approvedAt != nil }
        public var byAssistant: Bool { source == "assistant" }

        public init?(fields f: [String: JSONValue]) {
            guard let title = f["title"]?.stringValue, let host = f["host"]?.stringValue, let command = f["command"]?.stringValue, !command.isEmpty else { return nil }
            self.title = title
            self.host = InstantActions.hostKey(host)
            self.command = command
            shell = f["shell"]?.stringValue.flatMap(Shell.init(rawValue:)) ?? .default
            if case .number(let n)? = f["timeout_s"], n.rounded() == n, n >= Double(Limits.timeoutMin), n <= Double(Limits.timeoutMax) {
                timeoutS = Int(n)
            } else {
                timeoutS = Limits.timeoutDefault
            }
            asRoot = f["as_root"] == .bool(true)
            sudoItem = asRoot ? f["sudo_item"]?.stringValue.map(InstantActions.trimmed).flatMap { $0.isEmpty ? nil : $0 } : nil
            icon = f["icon"]?.stringValue.flatMap(Icon.init(rawValue:)) ?? .bolt
            color = f["color"]?.stringValue.flatMap(Tint.init(rawValue:)) ?? .accent
            source = f["source"]?.stringValue == "assistant" ? "assistant" : "owner"
            rollback = f["rollback"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
            sourceSession = f["source_session"]?.stringValue
            approvedAt = f["approved_at"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
            approvedOn = f["approved_on"]?.stringValue
            risk = f["risk"]?.stringValue.flatMap(Risk.init(rawValue:))
            readsOnly = f["reads_only"]?.boolValue
            lastRun = LastRun(f["last_run"])
        }

        public init?(_ e: Entity) {
            guard e.kind == .instant_action else { return nil }
            self.init(fields: e.fields)
        }

        /// The fields the approve route takes: exactly what the owner sees when they slide.
        public var approveFields: ApproveFields {
            ApproveFields(title: title, host: host, shell: shell.rawValue, command: command, timeout_s: timeoutS, as_root: asRoot, sudo_item: sudoItem,
                          rollback: rollback, icon: icon.rawValue, color: color.rawValue)
        }

        /// The sheet's and the assistant card's line for one that runs as root, or nil.
        public var rootLine: String? { InstantActions.rootLine(asRoot: asRoot, sudoItem: sudoItem, host: host) }

        /// The last-run line of the list and the machine's page.
        public var lastRunLine: String { InstantActions.resultLine(lastRun.map { RunFacts($0, host: host) }, timeoutS: Double(timeoutS)) }
    }

    /// The body of `POST /instant-actions/:id/approve`'s `fields`. `as_root` is sent only when it is true, and
    /// `sudo_item` only with it and not empty, so one that does not run as root sends what it did before.
    public struct ApproveFields: Codable, Equatable, Sendable {
        public var title: String
        public var host: String
        public var shell: String
        public var command: String
        public var timeout_s: Int
        public var as_root: Bool
        /// Only with `as_root`: trimmed, nil when empty.
        public var sudo_item: String?
        public var rollback: String?
        public var icon: String?
        public var color: String?

        public init(title: String, host: String, shell: String, command: String, timeout_s: Int, as_root: Bool = false, sudo_item: String? = nil,
                    rollback: String? = nil, icon: String? = nil, color: String? = nil) {
            self.title = title; self.host = host; self.shell = shell; self.command = command; self.timeout_s = timeout_s
            self.as_root = as_root
            self.sudo_item = as_root ? sudo_item.map(InstantActions.trimmed).flatMap { $0.isEmpty ? nil : $0 } : nil
            self.rollback = rollback; self.icon = icon; self.color = color
        }

        enum CodingKeys: String, CodingKey { case title, host, shell, command, timeout_s, as_root, sudo_item, rollback, icon, color }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(title: try c.decode(String.self, forKey: .title), host: try c.decode(String.self, forKey: .host),
                      shell: try c.decode(String.self, forKey: .shell), command: try c.decode(String.self, forKey: .command),
                      timeout_s: try c.decode(Int.self, forKey: .timeout_s), as_root: (try c.decodeIfPresent(Bool.self, forKey: .as_root)) ?? false,
                      sudo_item: try c.decodeIfPresent(String.self, forKey: .sudo_item), rollback: try c.decodeIfPresent(String.self, forKey: .rollback),
                      icon: try c.decodeIfPresent(String.self, forKey: .icon), color: try c.decodeIfPresent(String.self, forKey: .color))
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(title, forKey: .title)
            try c.encode(host, forKey: .host)
            try c.encode(shell, forKey: .shell)
            try c.encode(command, forKey: .command)
            try c.encode(timeout_s, forKey: .timeout_s)
            if as_root {
                try c.encode(true, forKey: .as_root)
                if let item = sudo_item.map(InstantActions.trimmed), !item.isEmpty { try c.encode(item, forKey: .sudo_item) }
            }
            try c.encodeIfPresent(rollback, forKey: .rollback)
            try c.encodeIfPresent(icon, forKey: .icon)
            try c.encodeIfPresent(color, forKey: .color)
        }

        /// The same fields for Save as draft, which writes through sync (the owner wrote it last, so `source` is theirs).
        /// An empty rollback is sent as "" so it clears one that was there; so is an item when it does not run as root,
        /// and `as_root` goes as false so turning it off is written.
        public var draft: [String: JSONValue] {
            ["title": .string(title), "host": .string(host), "shell": .string(shell), "command": .string(command),
             "timeout_s": .number(Double(timeout_s)), "as_root": .bool(as_root), "sudo_item": .string(as_root ? (sudo_item.map(InstantActions.trimmed) ?? "") : ""),
             "rollback": .string(rollback ?? ""), "icon": .string(icon ?? Icon.bolt.rawValue),
             "color": .string(color ?? Tint.accent.rawValue), "source": .string("owner")]
        }
    }

    // MARK: the hub's answers

    /// A machine an action may run on (`GET /instant-actions/hosts`), with the shells it offers.
    public struct Host: Codable, Equatable, Sendable, Identifiable {
        public var name: String
        /// `linux`, `macos` or `windows`.
        public var os: String
        /// The hub's own machine.
        public var local: Bool
        /// How the hub reaches it, in words ("ssh nas", "this machine").
        public var via: String
        public var shells: [String]
        public var id: String { name }

        public init(name: String, os: String, local: Bool = false, via: String = "", shells: [String]? = nil) {
            self.name = name; self.os = os; self.local = local; self.via = via
            self.shells = shells ?? InstantActions.shells(for: os).map(\.rawValue)
        }

        enum CodingKeys: String, CodingKey { case name, os, local, via, shells }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = try c.decode(String.self, forKey: .name)
            os = (try? c.decode(String.self, forKey: .os)) ?? ""
            local = (try? c.decodeIfPresent(Bool.self, forKey: .local)) ?? false
            via = (try? c.decodeIfPresent(String.self, forKey: .via)) ?? ""
            shells = (try? c.decodeIfPresent([String].self, forKey: .shells)) ?? InstantActions.shells(for: os).map(\.rawValue)
        }

        /// The shells it offers that this build knows, in the hub's order.
        public var offered: [Shell] { shells.compactMap(Shell.init(rawValue:)) }
    }

    /// One run (`POST /instant-actions/:id/run`, `GET /instant-actions/:id/runs[/:run_id]`).
    public struct Run: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var action_id: String
        public var host: String
        public var local: Bool?
        /// `running`, `done`, `failed` or `interrupted`; a state from a newer hub is kept and says nothing.
        public var state: String
        public var started_at: String
        public var ended_at: String?
        public var exit_code: Int?
        public var timed_out: Bool
        public var ms: Double?
        /// Only from `GET .../runs/:run_id`: redacted, at most 20,000 characters; absent once retention cleared it.
        public var output: String?
        public var journal_id: String?

        public init(id: String, action_id: String, host: String, local: Bool? = nil, state: String, started_at: String, ended_at: String? = nil,
                    exit_code: Int? = nil, timed_out: Bool = false, ms: Double? = nil, output: String? = nil, journal_id: String? = nil) {
            self.id = id; self.action_id = action_id; self.host = host; self.local = local; self.state = state; self.started_at = started_at
            self.ended_at = ended_at; self.exit_code = exit_code; self.timed_out = timed_out; self.ms = ms; self.output = output; self.journal_id = journal_id
        }

        enum CodingKeys: String, CodingKey { case id, action_id, host, local, state, started_at, ended_at, exit_code, timed_out, ms, output, journal_id }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            action_id = (try? c.decodeIfPresent(String.self, forKey: .action_id)) ?? ""
            host = (try? c.decodeIfPresent(String.self, forKey: .host)) ?? ""
            local = try? c.decodeIfPresent(Bool.self, forKey: .local)
            state = (try? c.decodeIfPresent(String.self, forKey: .state)) ?? ""
            started_at = (try? c.decodeIfPresent(String.self, forKey: .started_at)) ?? ""
            ended_at = try? c.decodeIfPresent(String.self, forKey: .ended_at)
            exit_code = (try? c.decodeIfPresent(Double.self, forKey: .exit_code)).flatMap { $0.map(Int.init) }
            timed_out = (try? c.decodeIfPresent(Bool.self, forKey: .timed_out)) ?? false
            ms = try? c.decodeIfPresent(Double.self, forKey: .ms)
            output = try? c.decodeIfPresent(String.self, forKey: .output)
            journal_id = try? c.decodeIfPresent(String.self, forKey: .journal_id)
        }

        public var running: Bool { state == RunState.running.rawValue }
        public var startedAt: Date? { ISO.date(started_at) }

        public func line(timeoutS: Int?) -> String { InstantActions.resultLine(RunFacts(self), timeoutS: timeoutS.map(Double.init)) }
    }

    /// What `POST /instant-actions/:id/run` came to, as the sheet shows it.
    public enum RunAnswer: Equatable, Sendable {
        /// A run: ended within 15 seconds (200), still running (202), or found after a lost answer (`followed`).
        case run(Run, followed: Bool)
        /// One of this action's runs is going already: one at a time, so this is the one to follow.
        case alreadyRunning(Run)
        /// Not approved: never saved with the slide, changed since, or its machine changed in Machines.
        case needsApproval(NeedsApproval?, message: String)
        /// The answer was lost and the hub has no run from this press: the slide may be offered again.
        case notStarted
    }

    /// The answer to a lost press could not be checked: whether it ran is not known, so the slide is not offered again
    /// until the recent runs say.
    public struct UnknownRun: Error, LocalizedError, Equatable, Sendable {
        public var errorDescription: String? { Texts.unknownRun }
    }

    /// Clocks differ between a device and its hub: a run that started up to this long before the press, by the device's
    /// clock, still counts as the press's own when its answer was lost.
    public static let clockSlack: TimeInterval = 120

    /// After a lost answer: whether the newest run (`runs?limit=1`) is the one this press started. It is when it is not
    /// the run that was newest before the press and it started after the press (with `clockSlack`). Following another
    /// device's run is harmless; sending the command again is what never happens.
    public static func followable(_ run: Run?, pressedAt: Date, knownBefore: String?) -> Bool {
        guard let run, run.id != knownBefore, let started = run.startedAt else { return false }
        return started >= pressedAt.addingTimeInterval(-clockSlack)
    }

    // MARK: words

    /// The words every client uses (packages/shared `INSTANT_TEXTS`), then the Apple apps' own.
    public enum Texts {
        public static let title = "Instant actions"
        public static let one = "Instant action"
        public static let none = "No instant actions yet."
        public static let showCommand = "Show command"
        public static let copy = "Copy"
        public static let close = "Close"
        public static let saveDraft = "Save as draft"
        public static let slideSave = "Slide up to save"
        public static let saving = "Saving"
        public static let slideRun = "Slide up to run"
        public static let running = "Running"
        public static let addToBar = "Add to bottom bar"
        public static let barFull = "The bottom bar is full. Make room in Settings, Theme, Bottom bar."
        public static let deleted = "Deleted instant action"
        public static let assistantWrote = "The assistant wrote this. Read it before you save it."
        public static let savedFromChat = "Saved. Run it from Tech, Instant actions."
        public static let notRun = "Not run yet."
        public static let asRoot = "Run as root"
        public static let sudoItem = "sudo password"
        public static let sudoItemHint = "The password manager item whose password sudo gets, only when it runs. Leave it empty when sudo asks no password on this machine."

        public static func needsApproval(_ reason: NeedsApproval) -> String {
            switch reason {
            case .never: return "Not saved for running yet. Read the command, then slide up to save it."
            case .changed: return "It changed since it was saved. Read the command, then slide up to save it again."
            case .machine_changed: return "Its machine changed in Machines since it was saved. Read the command, then slide up to save it again."
            }
        }

        // The Apple apps' own.
        public static let intro = "Buttons that each run one saved command on one of your machines. Every press needs a slide, and a command runs only as you saved it."
        public static let inBar = "In the bottom bar"
        public static let added = "Added to the bottom bar."
        public static let willNeedSlide = "Changing the machine, shell, command, time limit, Run as root or sudo password means it needs the slide again before it runs."
        public static let notStarted = "The hub did not start it. Slide again to run it."
        public static let unknownRun = "The hub did not answer, so it is not known whether it ran. Look at its recent runs before you slide again."
        public static let recentRuns = "Recent runs"
        public static let noRuns = "No runs yet."
        public static let outputGone = "The output was cleared, as Settings, Privacy keeps it."
        public static let noOutput = "No output."
        public static let commandsOff = "Commands on machines are off on this hub."
    }

    static func plural(_ n: Int, _ one: String, _ many: String) -> String { "\(n) \(n == 1 ? one : many)" }

    /// `Math.round` as JavaScript does it (halves up, toward positive infinity), so every client rounds the same.
    static func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }

    /// A time limit in words: "10 minutes", "45 seconds", "1 minute and 30 seconds", "1 hour". Whole seconds; the parts
    /// that are not zero, the last joined with "and".
    public static func durationWords(_ seconds: Double) -> String {
        let s = max(0, Int(jsRound(seconds)))
        let parts = [
            s / 3600 > 0 ? plural(s / 3600, "hour", "hours") : "",
            (s % 3600) / 60 > 0 ? plural((s % 3600) / 60, "minute", "minutes") : "",
            s % 60 > 0 ? plural(s % 60, "second", "seconds") : "",
        ].filter { !$0.isEmpty }
        if parts.isEmpty { return "0 seconds" }
        return parts.count == 1 ? parts[0] : parts.dropLast().joined(separator: ", ") + " and " + parts[parts.count - 1]
    }

    /// How long a run took, short: "2.1 s" under 10 seconds (never under 0.1), "14 s" under a minute, then "3 min 12 s"
    /// or "3 min".
    public static func elapsed(_ ms: Double) -> String {
        let tenths = Int(jsRound(max(0, ms) / 100))
        if tenths < 100 {
            let t = max(1, tenths)
            return "\(t / 10).\(t % 10) s"
        }
        let s = Int(jsRound(max(0, ms) / 1000))
        if s < 60 { return "\(s) s" }
        return s % 60 > 0 ? "\(s / 60) min \(s % 60) s" : "\(s / 60) min"
    }

    /// What a run, or an action's last run, needs to be told in words.
    public struct RunFacts: Equatable, Sendable {
        public var state: String?
        public var exitCode: Int?
        public var timedOut: Bool?
        public var ms: Double?
        public var host: String?
        public var local: Bool?

        public init(state: String?, exitCode: Int? = nil, timedOut: Bool? = nil, ms: Double? = nil, host: String? = nil, local: Bool? = nil) {
            self.state = state; self.exitCode = exitCode; self.timedOut = timedOut; self.ms = ms; self.host = host; self.local = local
        }

        public init(_ run: Run) {
            self.init(state: run.state, exitCode: run.exit_code, timedOut: run.timed_out, ms: run.ms, host: run.host, local: run.local)
        }

        public init(_ last: LastRun, host: String) {
            self.init(state: last.state.rawValue, exitCode: last.exitCode, timedOut: last.timedOut, ms: last.ms.map(Double.init), host: host, local: last.local)
        }
    }

    /// The result line every client shows for a run (the sheet, the list's last-run line, the machine's page). A state
    /// this build does not know says nothing (""). Cases: packages/shared/test/instant-action-cases.json.
    public static func resultLine(_ run: RunFacts?, timeoutS: Double? = nil) -> String {
        guard let run else { return Texts.notRun }
        let half = "It may be half done."
        if run.state == RunState.running.rawValue { return "Running." }
        guard let state = run.state.flatMap(RunState.init(rawValue:)) else { return "" }
        if run.timedOut == true {
            let limit = (timeoutS.flatMap { $0 > 0 ? $0 : nil }) ?? run.ms.map { $0 / 1000 }
            return limit.map { "Stopped after \(durationWords($0)). \(half)" } ?? "Stopped at its time limit. \(half)"
        }
        if state == .interrupted { return "Stopped when the hub restarted. \(half)" }
        if state == .done { return run.ms.map { "Done in \(elapsed($0))." } ?? "Done." }
        if run.exitCode == 255, run.local != true {
            let host = run.host ?? ""
            return "Could not reach \(host.isEmpty ? "the machine" : host)."
        }
        return run.exitCode.map { "Failed with exit code \($0)." } ?? "Failed."
    }
}
