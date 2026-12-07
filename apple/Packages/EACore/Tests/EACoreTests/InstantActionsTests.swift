import XCTest
@testable import EACore

/// Instant actions (InstantActions.swift, HubClient+InstantActions.swift): the cases in
/// packages/shared/test/instant-action-cases.json, which packages/shared's instantActions.test.ts reads too, so every
/// device words a run the same and refuses the same commands; the fields as an item reads; what takes the approval
/// away; the routes; and a press that is never sent twice.
final class InstantActionsTests: XCTestCase {
    private struct Cases: Decodable {
        struct RunCase: Decodable {
            struct Run: Decodable { var state: String?; var exit_code: Int?; var timed_out: Bool?; var ms: Double?; var host: String?; var local: Bool? }
            var name: String; var run: Run?; var timeout_s: Double?; var line: String
        }
        struct Duration: Decodable { var seconds: Double; var words: String }
        struct Elapsed: Decodable { var ms: Double; var text: String }
        struct TextCase: Decodable { var name: String; var text: String; var lines: Bool; var secrets: Bool; var issue: String?; var char: String?; var looks_like: String? }
        struct RootCase: Decodable { var name: String; var action: [String: JSONValue]; var line: String? }
        struct RootProblem: Decodable { var shell: String; var os: String; var problem: String? }
        var results: [RunCase]
        var durations: [Duration]
        var elapsed: [Elapsed]
        var texts: [TextCase]
        var roots: [RootCase]
        var root_problems: [RootProblem]
    }

    private func load() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }   // EACoreTests, Tests, EACore, Packages, apple: the repository
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: root.appendingPathComponent("packages/shared/test/instant-action-cases.json")))
    }

    // Secrets that look real are put together here, so no file in the repository holds one whole (as the shared test).
    private let fake = (
        key: ["-----BEGIN OPENSSH ", "PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH ", "PRIVATE KEY-----"].joined(),
        rsa: "-----BEGIN RSA " + "PRIVATE KEY-----",
        aws: "AKIA" + "ABCDEFGHIJKLMNOP",
        openai: "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0k1L2",
        anthropic: "sk-" + "ant-api03-" + "Zz9Yy8Xx7Ww6Vv5Uu4Tt3",
        github: "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
        githubPat: "github" + "_pat_" + "11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz",
        slack: "xo" + "xb-" + "1234567890-abcdefghij",
        bearer: "Bea" + "rer " + "eyJhbGciOiJIUzI1NiJ9.e30.abcdefghij"
    )

    // MARK: the shared cases

    func testResultLinesAsEveryClientWordsThem() throws {
        for c in try load().results {
            let facts = c.run.map { InstantActions.RunFacts(state: $0.state, exitCode: $0.exit_code, timedOut: $0.timed_out, ms: $0.ms, host: $0.host, local: $0.local) }
            XCTAssertEqual(InstantActions.resultLine(facts, timeoutS: c.timeout_s), c.line, c.name)
        }
    }

    func testTimeLimitsAndRunTimesInWords() throws {
        let file = try load()
        for c in file.durations { XCTAssertEqual(InstantActions.durationWords(c.seconds), c.words, "\(c.seconds)") }
        for c in file.elapsed { XCTAssertEqual(InstantActions.elapsed(c.ms), c.text, "\(c.ms)") }
    }

    func testTextsAreRefusedAsTheHubRefusesThem() throws {
        for c in try load().texts {
            let issue = InstantActions.textIssue(c.text, lines: c.lines, secrets: c.secrets)
            guard let want = c.issue else { XCTAssertNil(issue, c.name); continue }
            XCTAssertEqual(issue?.kind.rawValue, want, c.name)
            if let ch = c.char { XCTAssertEqual(issue?.char, ch, c.name) }
            if let l = c.looks_like { XCTAssertEqual(issue?.looksLike, l, c.name) }
        }
    }

    func testRunningAsRootIsWordedAndRefusedAsEveryClientDoes() throws {
        let file = try load()
        XCTAssertFalse(file.roots.isEmpty)
        XCTAssertFalse(file.root_problems.isEmpty)
        for c in file.roots {
            let a = c.action
            XCTAssertEqual(InstantActions.rootLine(asRoot: a["as_root"] == .bool(true), sudoItem: a["sudo_item"]?.stringValue, host: a["host"]?.stringValue), c.line, c.name)
        }
        for c in file.root_problems {
            let shell = try XCTUnwrap(InstantActions.Shell(rawValue: c.shell), c.shell)
            XCTAssertEqual(InstantActions.rootProblem(shell, os: c.os), c.problem, "\(c.shell) on \(c.os)")
        }
        XCTAssertTrue(InstantActions.rootOffered("linux"))
        XCTAssertTrue(InstantActions.rootOffered("macos"))
        XCTAssertFalse(InstantActions.rootOffered("windows"))
        XCTAssertFalse(InstantActions.rootOffered(nil))
    }

    // MARK: rules

    func testASecretTypedInIsRefusedAndOneByNameIsHowItGoesIn() {
        let expect: [(String, String)] = [
            (fake.key, "a private key"), (fake.rsa, "a private key"), (fake.aws, "an AWS access key"), (fake.openai, "an API key"),
            (fake.anthropic, "an API key"), (fake.github, "a GitHub token"), (fake.githubPat, "a GitHub token"), (fake.slack, "a Slack token"),
            (fake.bearer, "a bearer token"), (fake.bearer.lowercased(), "a bearer token"),
        ]
        for (secret, looks) in expect {
            let command = "curl -s -H 'X: \(secret)' http://server.lan/api"
            XCTAssertEqual(InstantActions.textIssue(command, lines: true, secrets: true), .init(kind: .secret, looksLike: looks), looks)
            let msg = InstantActions.commandProblem(command) ?? ""
            XCTAssertTrue(msg.contains("looks like \(looks)") && msg.contains("{{secret:Name}}"), msg)
            XCTAssertNil(InstantActions.textIssue(String(secret.split(separator: "\n")[0].prefix(60)), lines: false, secrets: false))
        }
        for ok in [
            "curl -H 'Authorization: Bearer {{secret:Router/token}}' http://router.lan/api/reboot",
            "PGPASSWORD={{secret:Database/password}} psql -h server -c 'select 1'",
            "echo {{ secret:Tech/Alarm panel }} | sudo -S true",
            "curl -H \"Authorization: Bearer $(cat /etc/aeneas/token)\" http://server.lan",
            "grep -c Bearer /var/log/nginx/access.log",
            "grep 'Bearer token-refresh-handler-service' app.log",
            "curl -H \"Authorization: Bearer $API_TOKEN_FOR_THE_ROUTER_2\" http://router.lan",
            "xoxo-sent-with-love-and-hugs",
            "pip install sk-learn-something-useful",
            "ssh-keygen -t ed25519-sk -f ~/.ssh/id_sk",
            "sk-short-name",
            "ls ~/.ssh && cat ~/.ssh/id_ed25519.pub",
            "echo {{secret:\(fake.aws)}}",
        ] { XCTAssertNil(InstantActions.commandProblem(ok), ok) }
    }

    func testTheEditorsCheckSaysWhatTheHubWould() {
        XCTAssertNil(InstantActions.commandProblem("uptime"))
        XCTAssertEqual(InstantActions.commandProblem("  "), "The command is empty.")
        XCTAssertNil(InstantActions.commandProblem(String(repeating: "x", count: 16_000)))
        XCTAssertEqual(InstantActions.commandProblem(String(repeating: "x", count: 16_001)), "The command is longer than 16,000 characters.")
        XCTAssertEqual(InstantActions.commandProblem("echo \u{202E}"), "The command has a character that does not show (U+202E) and can hide what it says. Take it out.")
        XCTAssertEqual(InstantActions.commandProblem("echo \u{07}"), "The command has a control character (U+0007). Only line breaks and tabs may be in it.")
        XCTAssertEqual(InstantActions.commandProblem("echo \(fake.aws)"),
                       "The command holds what looks like an AWS access key. Keep it in your password manager and write {{secret:Name}} in its place.")
        XCTAssertEqual(InstantActions.issueMessage(.title, .init(kind: .control, char: "U+000A")), "The title has a line break or control character (U+000A). Keep it to one line.")

        // Field by field, under each field of the editor.
        let ok = InstantActions.problems(title: " Restart nginx ", host: " NAS ", shell: .bash, command: "sudo systemctl restart nginx", timeoutS: 600, rollback: "", os: "linux")
        XCTAssertEqual(ok, [:])
        XCTAssertEqual(InstantActions.problems(title: "\u{FEFF}Restart", host: "nas", shell: .default, command: "x", timeoutS: 600, rollback: "", os: nil), [:],
                       "a byte order mark at an end is trimmed, as JavaScript's trim does")
        let bad = InstantActions.problems(title: "a\nb" + String(repeating: "t", count: 0), host: "my nas", shell: .bash, command: " ", timeoutS: 4,
                                          rollback: String(repeating: "r", count: 2_001), os: "windows")
        XCTAssertEqual(bad[.title], "The title has a line break or control character (U+000A). Keep it to one line.")
        XCTAssertEqual(bad[.machineName], "A machine's name has no spaces.")
        XCTAssertEqual(bad[.shell], "my nas does not offer Bash. Choose another shell.")
        XCTAssertEqual(bad[.command], "The command is empty.")
        XCTAssertEqual(bad[.timeLimit], "The time limit is from 5 seconds to 1 hour.")
        XCTAssertEqual(bad[.rollback], "The rollback is longer than 2,000 characters.")
        XCTAssertEqual(InstantActions.problems(title: "", host: "", shell: .default, command: "x", timeoutS: 3600, rollback: "", os: nil)[.machineName], "Choose a machine.")
        XCTAssertEqual(InstantActions.problems(title: String(repeating: "t", count: 61), host: "nas", shell: .default, command: "x", timeoutS: 5, rollback: "", os: nil)[.title],
                       "The title is longer than 60 characters.")
        // Running as root: Bash or Python on a Linux or Mac machine, and a password manager item's name on one line.
        func root(_ shell: InstantActions.Shell, _ os: String?, item: String = "") -> [InstantActions.Field: String] {
            InstantActions.problems(title: "Restart Samba", host: "nas", shell: shell, command: "systemctl restart smbd", timeoutS: 600, rollback: "", os: os,
                                    asRoot: true, sudoItem: item)
        }
        XCTAssertEqual(root(.bash, "linux", item: " Storage sudo "), [:])
        XCTAssertEqual(root(.python, "macos"), [:])
        XCTAssertEqual(root(.default, "linux")[.asRoot], "Run as root runs Bash or Python. Choose one of them as the shell.")
        XCTAssertEqual(root(.python, "windows")[.asRoot],
                       "Run as root is for Linux and Mac machines. On Windows, an administrator's SSH session already runs as administrator.")
        XCTAssertEqual(root(.default, nil)[.asRoot], "Run as root runs Bash or Python. Choose one of them as the shell.", "the machine not known yet: the shell still says")
        XCTAssertNil(root(.bash, nil)[.asRoot], "the hub checks the machine when it saves")
        XCTAssertEqual(root(.bash, "linux", item: "Storage\nsudo")[.sudoItem],
                       "The sudo password item has a line break or control character (U+000A). Keep it to one line.")
        XCTAssertEqual(root(.bash, "linux", item: String(repeating: "x", count: 201))[.sudoItem], "The sudo password item is longer than 200 characters.")
        XCTAssertNil(root(.bash, "linux", item: String(repeating: "x", count: 200))[.sudoItem])
        XCTAssertEqual(root(.bash, "linux", item: fake.aws)[.sudoItem],
                       "The sudo password item holds what looks like an AWS access key. Keep it in your password manager and write {{secret:Name}} in its place.")
        XCTAssertEqual(InstantActions.problems(title: "x", host: "nas", shell: .default, command: "x", timeoutS: 600, rollback: "", os: "windows", sudoItem: "a\nb"), [:],
                       "not as root: neither is looked at")
        // A pasted Windows line end becomes a plain one, which the hub takes.
        XCTAssertEqual(InstantActions.normalizedLines("a\r\nb\rc"), "a\nb\nc")
        XCTAssertNil(InstantActions.commandProblem(InstantActions.normalizedLines("echo hi\r\necho there")))
    }

    func testShellsByTheMachinesOS() {
        XCTAssertEqual(InstantActions.shells(for: "linux"), [.default, .bash, .python])
        XCTAssertEqual(InstantActions.shells(for: "macos"), [.default, .bash, .python])
        XCTAssertEqual(InstantActions.shells(for: "windows"), [.default, .python])
        XCTAssertEqual(InstantActions.shells(for: "freebsd"), [])
        XCTAssertEqual(InstantActions.shells(for: nil), [])
        XCTAssertFalse(InstantActions.shellAllowed(.bash, os: "windows"))
        XCTAssertTrue(InstantActions.shellAllowed(.python, os: "windows"))
        XCTAssertEqual(InstantActions.shellLabel(.default, os: "windows"), "PowerShell")
        XCTAssertEqual(InstantActions.shellLabel(.default, os: "linux"), "Default shell")
        XCTAssertEqual(InstantActions.shellLabel(.default, os: "macos"), "Default shell")
        XCTAssertEqual(InstantActions.shellLabel(.bash, os: "linux"), "Bash")
        XCTAssertEqual(InstantActions.shellLabel(.python, os: "windows"), "Python")
        XCTAssertEqual(InstantActions.Shell.allCases.map(\.rawValue), ["default", "bash", "python"])
    }

    func testWhichChangesTakeTheApprovalAway() throws {
        let good: [String: JSONValue] = ["title": "Restart nginx", "host": "nas", "command": "sudo systemctl restart nginx"]
        var stored = good
        stored["shell"] = "default"; stored["timeout_s"] = 600; stored["approved_at"] = "2026-12-05T10:00:00.000Z"
        XCTAssertEqual(InstantActions.approvalFields, ["host", "shell", "command", "timeout_s", "as_root", "sudo_item"])
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: ["title": "Restart the web server", "icon": "restart", "color": "danger", "rollback": "start it"]))
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: ["command": "sudo systemctl restart nginx"]), "the same command")
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: ["host": " NAS "]), "the same machine as the hub stores it")
        XCTAssertFalse(InstantActions.clearsApproval(stored: good, patch: ["shell": "default", "timeout_s": 600]), "the defaults it already had")
        XCTAssertTrue(InstantActions.clearsApproval(stored: stored, patch: ["command": "sudo systemctl reload nginx"]))
        XCTAssertTrue(InstantActions.clearsApproval(stored: stored, patch: ["host": "server"]))
        XCTAssertTrue(InstantActions.clearsApproval(stored: stored, patch: ["shell": "bash"]))
        XCTAssertTrue(InstantActions.clearsApproval(stored: stored, patch: ["timeout_s": 60]))
        // Running as root, and which password sudo gets, are part of what the owner approved.
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: ["as_root": false]), "not as root, as it was")
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: ["sudo_item": ""]), "no item, as it was")
        XCTAssertTrue(InstantActions.clearsApproval(stored: stored, patch: ["as_root": true]))
        var root = stored
        root["shell"] = "bash"; root["as_root"] = true; root["sudo_item"] = "Storage sudo"
        XCTAssertFalse(InstantActions.clearsApproval(stored: root, patch: ["sudo_item": " Storage sudo "]), "the same item as the hub stores it")
        XCTAssertTrue(InstantActions.clearsApproval(stored: root, patch: ["sudo_item": "Other sudo"]))
        XCTAssertTrue(InstantActions.clearsApproval(stored: root, patch: ["sudo_item": ""]))
        XCTAssertTrue(InstantActions.clearsApproval(stored: root, patch: ["as_root": false]))
        // What the editor writes over one that runs as root, unchanged, keeps the approval; turning it off does not.
        let same = try XCTUnwrap(InstantActions.Action(fields: root)).approveFields
        XCTAssertFalse(InstantActions.clearsApproval(stored: root, patch: same.draft))
        var off = same
        off.as_root = false
        XCTAssertTrue(InstantActions.clearsApproval(stored: root, patch: off.draft))
        XCTAssertFalse(InstantActions.clearsApproval(stored: stored, patch: try XCTUnwrap(InstantActions.Action(fields: stored)).approveFields.draft),
                       "an action from before Run as root, saved again as it is")
        XCTAssertTrue(InstantActions.approved(stored))
        XCTAssertFalse(InstantActions.approved(good))
        XCTAssertFalse(InstantActions.approved(["approved_at": ""]))
    }

    func testAnItemReadsWithItsDefaultsAndADamagedFieldDoesNotLoseTheButton() throws {
        let good: [String: JSONValue] = ["title": "Restart nginx", "host": "NAS", "command": "sudo systemctl restart nginx",
                                         "last_run": ["id": "r", "at": "2026-12-05T10:00:00.000Z", "state": "someday", "exit_code": 0], "icon": "rocket", "timeout_s": 99999]
        let a = try XCTUnwrap(InstantActions.Action(fields: good))
        XCTAssertEqual(a.host, "nas")
        XCTAssertEqual(a.shell, .default)
        XCTAssertEqual(a.timeoutS, 600)
        XCTAssertEqual(a.icon, .bolt)
        XCTAssertEqual(a.color, .accent)
        XCTAssertEqual(a.source, "owner")
        XCTAssertNil(a.lastRun)
        XCTAssertFalse(a.approved)
        XCTAssertEqual(a.lastRunLine, "Not run yet.")
        XCTAssertNil(InstantActions.Action(fields: ["title": "x", "host": "nas"]))
        XCTAssertNil(InstantActions.Action(fields: ["title": "x", "host": "nas", "command": ""]))
        let b = try XCTUnwrap(InstantActions.Action(fields: [
            "title": "Back up photos", "host": "server", "command": "print(1)", "shell": "python", "timeout_s": 30, "rollback": "undo", "source": "assistant",
            "source_session": "s1", "approved_at": "2026-12-05T10:00:00.000Z", "approved_on": "Robin's Mac", "risk": "high", "reads_only": false,
            "last_run": ["id": "r1", "at": "2026-12-05T10:01:00.000Z", "state": "failed", "exit_code": 255, "ms": 3000],
        ]))
        XCTAssertEqual(b.shell, .python)
        XCTAssertEqual(b.timeoutS, 30)
        XCTAssertEqual(b.risk, .high)
        XCTAssertTrue(b.byAssistant)
        XCTAssertTrue(b.approved)
        XCTAssertEqual(b.lastRun?.exitCode, 255)
        XCTAssertEqual(b.lastRunLine, "Could not reach server.", "the action's machine names a last run")
        // The last run's own rules: an exit code must be there (null is fine), a time is not negative.
        XCTAssertNotNil(InstantActions.LastRun(["id": "r1", "at": "2026-12-05T10:01:00.000Z", "state": "interrupted", "exit_code": nil, "timed_out": true, "local": true]))
        XCTAssertNil(InstantActions.LastRun(["id": "r1", "at": "2026-12-05T10:01:00.000Z", "state": "done"]))
        XCTAssertNil(InstantActions.LastRun(["id": "r1", "at": "2026-12-05T10:01:00.000Z", "state": "done", "exit_code": 0, "ms": -1]))
        // What the slide sends, and Save as draft.
        let body = b.approveFields
        XCTAssertEqual(body, InstantActions.ApproveFields(title: "Back up photos", host: "server", shell: "python", command: "print(1)", timeout_s: 30, rollback: "undo", icon: "bolt", color: "accent"))
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONCoding.data(body)) as? [String: Any])
        XCTAssertEqual(Set(sent.keys), ["color", "command", "host", "icon", "rollback", "shell", "timeout_s", "title"])
        XCTAssertEqual(body.draft["source"], "owner")
        XCTAssertEqual(body.draft["timeout_s"], 30)
        XCTAssertTrue(Set(body.draft.keys).isDisjoint(with: InstantActions.hubFields), "a draft never writes what only the hub writes")
        var none = body
        none.rollback = nil
        XCTAssertEqual(none.draft["rollback"], "", "an emptied rollback is cleared")
        XCTAssertFalse(Set((try JSONSerialization.jsonObject(with: JSONCoding.data(none)) as? [String: Any])?.keys.map { $0 } ?? []).contains("rollback"))
        XCTAssertEqual(body.draft["as_root"], false, "a draft writes Run as root off, so turning it off is written")
        XCTAssertEqual(body.draft["sudo_item"], "")
    }

    func testRunningAsRootReadsOffUnlessSaidAndSendsOnlyWhenOn() throws {
        let good: [String: JSONValue] = ["title": "Restart Samba", "host": "nas", "command": "systemctl restart smbd", "shell": "bash"]
        let off = try XCTUnwrap(InstantActions.Action(fields: good))
        XCTAssertFalse(off.asRoot, "absent is false, so actions written before it stay as they were")
        XCTAssertNil(off.sudoItem)
        XCTAssertNil(off.rootLine)
        var f = good
        f["as_root"] = true; f["sudo_item"] = "  Storage sudo  "
        let on = try XCTUnwrap(InstantActions.Action(fields: f))
        XCTAssertTrue(on.asRoot)
        XCTAssertEqual(on.sudoItem, "Storage sudo")
        XCTAssertEqual(on.rootLine, "Runs as root, with the sudo password from Storage sudo.")
        f["sudo_item"] = "  "
        XCTAssertNil(try XCTUnwrap(InstantActions.Action(fields: f)).sudoItem)
        XCTAssertEqual(try XCTUnwrap(InstantActions.Action(fields: f)).rootLine, "Runs as root. sudo must ask no password on nas.")
        // An item's name is read only while it runs as root, and only true is true.
        f["as_root"] = false; f["sudo_item"] = "Storage sudo"
        XCTAssertNil(try XCTUnwrap(InstantActions.Action(fields: f)).sudoItem)
        f["as_root"] = "yes"
        XCTAssertFalse(try XCTUnwrap(InstantActions.Action(fields: f)).asRoot)

        // The slide sends as_root only when on, and the item only with it and not empty.
        func keys(_ b: InstantActions.ApproveFields) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONCoding.data(b)) as? [String: Any])
        }
        let sent = try keys(on.approveFields)
        XCTAssertEqual(sent["as_root"] as? Bool, true)
        XCTAssertEqual(sent["sudo_item"] as? String, "Storage sudo")
        XCTAssertEqual(on.approveFields.draft["as_root"], true)
        XCTAssertEqual(on.approveFields.draft["sudo_item"], "Storage sudo")
        let noItem = try keys(InstantActions.ApproveFields(title: "t", host: "nas", shell: "bash", command: "x", timeout_s: 600, as_root: true, sudo_item: " "))
        XCTAssertEqual(noItem["as_root"] as? Bool, true)
        XCTAssertNil(noItem["sudo_item"])
        let notRoot = InstantActions.ApproveFields(title: "t", host: "nas", shell: "bash", command: "x", timeout_s: 600, as_root: false, sudo_item: "Storage sudo")
        XCTAssertNil(notRoot.sudo_item, "an item is kept only with as_root")
        XCTAssertNil(try keys(notRoot)["as_root"])
        XCTAssertNil(try keys(notRoot)["sudo_item"])
        XCTAssertEqual(notRoot.draft["sudo_item"], "", "a draft clears an item that was there")
        // Read back as sent.
        XCTAssertEqual(try JSONDecoder().decode(InstantActions.ApproveFields.self, from: JSONCoding.data(on.approveFields)), on.approveFields)
        XCTAssertEqual(try JSONDecoder().decode(InstantActions.ApproveFields.self, from: JSONCoding.data(notRoot)), notRoot)
    }

    func testTheWordsAreThoseOfEveryClientInPlainEnglish() {
        typealias T = InstantActions.Texts
        XCTAssertEqual(T.slideSave, "Slide up to save")
        XCTAssertEqual(T.saving, "Saving")
        XCTAssertEqual(T.slideRun, "Slide up to run")
        XCTAssertEqual(T.running, "Running")
        XCTAssertEqual(T.assistantWrote, "The assistant wrote this. Read it before you save it.")
        XCTAssertEqual(T.savedFromChat, "Saved. Run it from Tech, Instant actions.")
        XCTAssertEqual(T.barFull, "The bottom bar is full. Make room in Settings, Theme, Bottom bar.")
        XCTAssertEqual(T.deleted, "Deleted instant action")
        XCTAssertEqual(T.needsApproval(.never), "Not saved for running yet. Read the command, then slide up to save it.")
        XCTAssertEqual(T.needsApproval(.machine_changed), "Its machine changed in Machines since it was saved. Read the command, then slide up to save it again.")
        XCTAssertEqual(T.asRoot, "Run as root")
        XCTAssertEqual(T.sudoItem, "sudo password")
        XCTAssertEqual(T.sudoItemHint, "The password manager item whose password sudo gets, only when it runs. Leave it empty when sudo asks no password on this machine.")
        let all = [T.title, T.one, T.none, T.showCommand, T.copy, T.close, T.saveDraft, T.slideSave, T.saving, T.slideRun, T.running, T.addToBar, T.barFull,
                   T.deleted, T.assistantWrote, T.savedFromChat, T.notRun, T.asRoot, T.sudoItem, T.sudoItemHint, T.intro, T.inBar, T.added, T.willNeedSlide,
                   T.notStarted, T.unknownRun, T.recentRuns, T.noRuns, T.outputGone, T.noOutput, T.commandsOff]
            + [InstantActions.NeedsApproval.never, .changed, .machine_changed].map(T.needsApproval)
            + InstantActions.Icon.allCases.map(\.label) + InstantActions.Tint.allCases.map(\.label)
        for text in all {
            XCTAssertFalse(text.contains("\u{2014}") || text.contains("\u{2013}") || text.contains("!"), text)
        }
        // Each icon has a symbol, and they differ.
        XCTAssertEqual(Set(InstantActions.Icon.allCases.map(\.symbol)).count, 8)
        XCTAssertEqual(InstantActions.Icon.allCases.map(\.rawValue), ["bolt", "power", "play", "stop", "restart", "trash", "shield", "terminal"])
        XCTAssertEqual(InstantActions.Tint.allCases.map(\.rawValue), ["accent", "danger", "warn", "ok"])
    }

    func testTheContractNamesTheSameFieldsAndWords() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let contract = try String(contentsOf: root.appendingPathComponent("packages/shared/CONTRACT.md"), encoding: .utf8)
        XCTAssertTrue(contract.contains("### instant_action"))
        XCTAssertTrue(contract.contains("`default | bash | python`"))
        XCTAssertTrue(contract.contains("`bolt | power | play | stop | restart | trash | shield | terminal`"))
        XCTAssertTrue(contract.contains("`accent | danger | warn | ok`"))
        for k in InstantActions.approvalFields + InstantActions.hubFields.sorted() { XCTAssertTrue(contract.contains("`\(k)`"), k) }
        XCTAssertTrue(Kind.allCases.contains(.instant_action))
    }

    // MARK: the routes

    func testTheRoutesAndWhatTheySend() async throws {
        let t = FakeTransport()
        let c = HubClient(transport: t)
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e"
        t.responses = [(200, Data(#"{"hosts":[{"name":"nas","os":"linux","local":false,"via":"ssh nas","shells":["default","bash","python"]},{"name":"desk-pc","os":"windows","local":false,"via":"ssh desk-pc"},{"name":"server","os":"macos","local":true,"via":"this machine","shells":["default","bash","python","zsh"]}]}"#.utf8))]
        let hosts = try await c.instantHosts()
        XCTAssertEqual(t.calls.last?.path, "instant-actions/hosts")
        XCTAssertEqual(hosts.map(\.name), ["nas", "desk-pc", "server"])
        XCTAssertEqual(hosts[1].offered, [.default, .python], "an older hub's answer without shells: the OS's")
        XCTAssertEqual(hosts[2].offered, [.default, .bash, .python], "a shell this build does not know is left out")
        XCTAssertTrue(hosts[2].local)

        let action = #"{"action":{"id":"\#(id)","kind":"instant_action","space":"personal","created_at":"2026-12-05T10:00:00.000Z","updated_at":"2026-12-05T10:00:00.000Z","fields":{"title":"Restart nginx","host":"nas","command":"x","approved_at":"2026-12-05T10:00:00.000Z"}}}"#
        t.responses = [(200, Data(action.utf8))]
        let fields = InstantActions.ApproveFields(title: "Restart nginx", host: "nas", shell: "default", command: "x", timeout_s: 600, icon: "bolt", color: "accent")
        let saved = try await c.approveInstantAction(id, fields: fields, create: true)
        XCTAssertEqual(t.calls.last?.method, "POST")
        XCTAssertEqual(t.calls.last?.path, "instant-actions/\(id)/approve")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: t.calls.last?.body ?? Data()) as? [String: Any])
        XCTAssertEqual(sent["create"] as? Bool, true)
        XCTAssertEqual((sent["fields"] as? [String: Any])?["command"] as? String, "x")
        XCTAssertNil((sent["fields"] as? [String: Any])?["rollback"])
        XCTAssertTrue(InstantActions.Action(saved)?.approved == true)
        t.responses = [(200, Data(action.utf8))]
        _ = try await c.approveInstantAction(id, fields: fields)
        XCTAssertNil((try JSONSerialization.jsonObject(with: t.calls.last?.body ?? Data()) as? [String: Any])?["create"], "create only for a new one")
        XCTAssertNil(((try JSONSerialization.jsonObject(with: t.calls.last?.body ?? Data()) as? [String: Any])?["fields"] as? [String: Any])?["as_root"])
        t.responses = [(200, Data(action.utf8))]
        _ = try await c.approveInstantAction(id, fields: InstantActions.ApproveFields(title: "Restart Samba", host: "nas", shell: "bash", command: "x", timeout_s: 600,
                                                                                    as_root: true, sudo_item: "Storage sudo", icon: "bolt", color: "accent"))
        let rootSent = (try JSONSerialization.jsonObject(with: t.calls.last?.body ?? Data()) as? [String: Any])?["fields"] as? [String: Any]
        XCTAssertEqual(rootSent?["as_root"] as? Bool, true)
        XCTAssertEqual(rootSent?["sudo_item"] as? String, "Storage sudo")

        t.responses = [(200, Data(action.utf8))]
        _ = try await c.unapproveInstantAction(id)
        XCTAssertEqual(t.calls.last?.path, "instant-actions/\(id)/unapprove")

        t.responses = [(200, Data(#"{"runs":[{"id":"r2","action_id":"\#(id)","host":"nas","state":"done","started_at":"2026-12-05T10:02:00.000Z","exit_code":0,"timed_out":false,"ms":2100,"journal_id":"j2"}]}"#.utf8))]
        let runs = try await c.instantRuns(id, limit: 99)
        XCTAssertEqual(t.calls.last?.path, "instant-actions/\(id)/runs")
        XCTAssertEqual(t.calls.last?.query, ["limit": "50"])
        XCTAssertEqual(runs.first?.line(timeoutS: 600), "Done in 2.1 s.")

        t.responses = [(200, Data(#"{"run":{"id":"r2","action_id":"\#(id)","host":"nas","state":"failed","started_at":"2026-12-05T10:02:00.000Z","exit_code":1,"timed_out":false,"output":"nginx: not found"}}"#.utf8))]
        let one = try await c.instantRun(id, runId: "r2", wait: 60)
        XCTAssertEqual(t.calls.last?.path, "instant-actions/\(id)/runs/r2")
        XCTAssertEqual(t.calls.last?.query, ["wait": "20"])
        XCTAssertEqual(one.output, "nginx: not found")
        XCTAssertEqual(one.line(timeoutS: 600), "Failed with exit code 1.")
        XCTAssertNil(one.journal_id)
    }

    func testARunWaitsLongerThanOtherRequests() {
        XCTAssertEqual(HTTPTransport.timeout(path: "instant-actions/0f8fad5b-d9cb-469f-a165-70867728950e/run"), 30)
        XCTAssertEqual(HTTPTransport.timeout(path: "instant-actions/0f8fad5b-d9cb-469f-a165-70867728950e/runs/r2"), 30)
        XCTAssertNil(HTTPTransport.timeout(path: "instant-actions/0f8fad5b-d9cb-469f-a165-70867728950e/runs"))
        XCTAssertNil(HTTPTransport.timeout(path: "instant-actions/hosts"))
        XCTAssertNil(HTTPTransport.timeout(path: "instant-actions/0f8fad5b-d9cb-469f-a165-70867728950e/approve"))
    }

    func testTheHubsAnswersToARun() async throws {
        let t = FakeTransport()
        let c = HubClient(transport: t)
        let run = #"{"id":"r3","action_id":"a","host":"nas","state":"running","started_at":"2026-12-05T10:02:00.000Z","exit_code":null,"timed_out":false,"journal_id":"j3"}"#
        t.responses = [(202, Data(#"{"run":\#(run)}"#.utf8))]
        guard case .run(let r, let followed) = try await c.runInstantAction("a", requestId: "q1") else { return XCTFail("a run") }
        XCTAssertTrue(r.running)
        XCTAssertFalse(followed)
        XCTAssertEqual(InstantActions.resultLine(InstantActions.RunFacts(r)), "Running.")
        XCTAssertEqual((try JSONSerialization.jsonObject(with: t.calls.last?.body ?? Data()) as? [String: Any])?["request_id"] as? String, "q1")

        t.responses = [(409, Data(#"{"error":"not approved","needs_approval":true,"reason":"changed"}"#.utf8))]
        let changed = try await c.runInstantAction("a", requestId: nil)
        XCTAssertEqual(changed, .needsApproval(.changed, message: "It changed since it was saved. Read the command, then slide up to save it again."))
        t.responses = [(409, Data(#"{"error":"Saved for running on a newer hub.","needs_approval":true,"reason":"later"}"#.utf8))]
        let later = try await c.runInstantAction("a", requestId: nil)
        XCTAssertEqual(later, .needsApproval(nil, message: "Saved for running on a newer hub."))

        t.responses = [(409, Data(#"{"error":"It is running already.","run":\#(run)}"#.utf8))]
        guard case .alreadyRunning(let going) = try await c.runInstantAction("a", requestId: nil) else { return XCTFail("already running") }
        XCTAssertEqual(going.id, "r3")

        t.responses = [(409, Data(#"{"error":"Commands on machines are off on this hub."}"#.utf8))]
        do { _ = try await c.runInstantAction("a", requestId: nil); XCTFail("refused") } catch HubError.http(let status, let message) {
            XCTAssertEqual(status, 409)
            XCTAssertEqual(message, InstantActions.Texts.commandsOff)
        }
        t.responses = [(422, Data(#"{"error":"nas is not in Machines."}"#.utf8))]
        do { _ = try await c.runInstantAction("a", requestId: nil); XCTFail("refused") } catch HubError.http(let status, _) { XCTAssertEqual(status, 422) }
    }

    /// Client obligations 7: a lost answer is never sent again; the run the press started is followed, and only when
    /// the hub has none is the slide offered again.
    func testALostAnswerIsFollowedAndNeverSentAgain() async throws {
        let pressed = try XCTUnwrap(ISO.date("2026-12-05T10:02:00.000Z"))
        func runs(_ id: String, at: String) -> (Int, Data) {
            (200, Data(#"{"runs":[{"id":"\#(id)","action_id":"a","host":"nas","state":"running","started_at":"\#(at)","exit_code":null,"timed_out":false}]}"#.utf8))
        }
        // The answer is lost; the hub has a new run from just after the press: followed.
        let t = ScriptedTransport([.fail, .answer(runs("r9", at: "2026-12-05T10:02:01.000Z"))])
        let c = HubClient(transport: t)
        let got = try await c.pressInstantAction("a", requestId: "q", pressedAt: pressed, knownBefore: "r8", pause: .milliseconds(1))
        XCTAssertEqual(got.followedRunId, "r9")
        XCTAssertEqual(t.calls.map(\.method), ["POST", "GET"], "the run was sent once")
        XCTAssertEqual(t.calls.last?.query, ["limit": "1"])

        // The newest is the one known before the press: this press started nothing, so the slide is offered again.
        let t2 = ScriptedTransport([.fail, .answer(runs("r8", at: "2026-12-05T10:02:05.000Z"))])
        let none = try await HubClient(transport: t2).pressInstantAction("a", pressedAt: pressed, knownBefore: "r8", pause: .milliseconds(1))
        XCTAssertEqual(none, .notStarted)
        XCTAssertEqual(t2.calls.filter { $0.method == "POST" }.count, 1)

        // No runs at all: not started.
        let t3 = ScriptedTransport([.answer((504, Data())), .answer((200, Data(#"{"runs":[]}"#.utf8)))])
        let empty = try await HubClient(transport: t3).pressInstantAction("a", pressedAt: pressed, knownBefore: nil, pause: .milliseconds(1))
        XCTAssertEqual(empty, .notStarted)

        // The runs cannot be read either: not known, and nothing is sent again.
        let t4 = ScriptedTransport([.fail, .fail, .fail, .fail])
        do {
            _ = try await HubClient(transport: t4).pressInstantAction("a", pressedAt: pressed, knownBefore: nil, checks: 3, pause: .milliseconds(1))
            XCTFail("not known")
        } catch is InstantActions.UnknownRun {}
        XCTAssertEqual(t4.calls.map(\.method), ["POST", "GET", "GET", "GET"])

        // A run from well before the press (another device's) is not this press's, even with a new id.
        XCTAssertFalse(InstantActions.followable(InstantActions.Run(id: "r1", action_id: "a", host: "nas", state: "done", started_at: "2026-12-05T09:50:00.000Z"),
                                                 pressedAt: pressed, knownBefore: nil))
        // A hub clock a little behind the device's still counts.
        XCTAssertTrue(InstantActions.followable(InstantActions.Run(id: "r1", action_id: "a", host: "nas", state: "done", started_at: "2026-12-05T10:01:30.000Z"),
                                                pressedAt: pressed, knownBefore: nil))
        XCTAssertFalse(InstantActions.followable(nil, pressedAt: pressed, knownBefore: nil))
    }

    func testARunIsFollowedUntilItEnds() async throws {
        func run(_ state: String) -> (Int, Data) {
            (200, Data(#"{"run":{"id":"r1","action_id":"a","host":"nas","state":"\#(state)","started_at":"2026-12-05T10:02:00.000Z","exit_code":0,"timed_out":false,"ms":14400,"output":"ok"}}"#.utf8))
        }
        let t = ScriptedTransport([.answer(run("running")), .fail, .answer(run("running")), .answer(run("done"))])
        let seen = Seen()
        let end = try await HubClient(transport: t).followInstantRun("a", runId: "r1", pause: .milliseconds(1)) { await seen.add($0.state) }
        XCTAssertEqual(end.state, "done")
        XCTAssertEqual(end.line(timeoutS: 600), "Done in 14 s.")
        let states = await seen.states
        XCTAssertEqual(states, ["running", "running", "done"])
        XCTAssertTrue(t.calls.allSatisfy { $0.query == ["wait": "20"] })
    }

    // MARK: the chat

    func testTheAssistantsCardIsCarriedByTheReplyAndTheStream() throws {
        let stored = try JSONCoding.decode(AIStoredMessage.self, from: Data(#"{"role":"assistant","content":"Here it is.","instant_action":{"id":"a1"}}"#.utf8))
        XCTAssertEqual(stored.instant_action, ChatInstantAction(id: "a1"))
        XCTAssertNil(try JSONCoding.decode(AIStoredMessage.self, from: Data(#"{"role":"assistant","content":"x"}"#.utf8)).instant_action)
        let reply = try JSONCoding.decode(ChatResponse.self, from: Data(#"{"reply":"x","model":"m","backend":"b","redactions":0,"rules_applied":[],"instant_action":{"id":"a2"}}"#.utf8))
        XCTAssertEqual(reply.instant_action?.id, "a2")
        XCTAssertEqual(HubClient.chatEvent(SSEMessage(event: "instant_action", data: #"{"id":"a3"}"#)), .instantAction("a3"))
        XCTAssertNil(HubClient.chatEvent(SSEMessage(event: "instant_action", data: #"{"id":""}"#)))
        XCTAssertNil(HubClient.chatEvent(SSEMessage(event: "something_new", data: "{}")), "events this build does not know are skipped")
        XCTAssertEqual(HubClient.chatEvent(SSEMessage(event: "token", data: #"{"token":"Hi"}"#)), .token("Hi"))
    }
}

private extension InstantActions.RunAnswer {
    var followedRunId: String? { if case .run(let r, true) = self { return r.id }; return nil }
}

private actor Seen {
    var states: [String] = []
    func add(_ s: String) { states.append(s) }
}

/// Answers in order: a lost answer (`fail`) or a status and body.
private final class ScriptedTransport: HubTransport, @unchecked Sendable {
    enum Step { case fail, answer((Int, Data)) }
    private var steps: [Step]
    private(set) var calls: [FakeTransport.Call] = []
    init(_ steps: [Step]) { self.steps = steps }

    func send(method: String, path: String, query: [String: String], body: Data?) async throws -> (status: Int, data: Data) {
        calls.append(.init(method: method, path: path, query: query, body: body))
        guard !steps.isEmpty else { throw HubError.transport("The request timed out.") }
        switch steps.removeFirst() {
        case .fail: throw HubError.transport("The request timed out.")
        case .answer(let a): return a
        }
    }
}
