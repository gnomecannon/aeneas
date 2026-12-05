import Foundation

// Tech: instant actions (CONTRACT.md section 3; module `homelab`): the machines an action can run on, saving one with
// the slide (approve), taking that back, running one and reading its runs. Saving as a draft is a plain synced write.

private struct NoBody: Encodable {}

extension HubClient {
    static func instantPath(_ id: String, _ rest: String = "") -> String {
        "instant-actions/\(id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id)\(rest)"
    }

    /// `GET /instant-actions/hosts`: the machines an action may run on, each with the shells its OS offers.
    public func instantHosts() async throws -> [InstantActions.Host] {
        struct R: Decodable { var hosts: [InstantActions.Host] }
        return try await get("instant-actions/hosts", as: R.self).hosts
    }

    /// `POST /instant-actions/:id/approve`: the slide. Writes exactly `fields` and records the hub's approval of them in
    /// one go; `create` makes the action when the hub does not have it yet (a new one saved straight away).
    public func approveInstantAction(_ id: String, fields: InstantActions.ApproveFields, create: Bool = false) async throws -> Entity {
        struct B: Encodable { var fields: InstantActions.ApproveFields; var create: Bool? }
        struct R: Decodable { var action: Entity }
        return try await post(Self.instantPath(id, "/approve"), B(fields: fields, create: create ? true : nil), as: R.self).action
    }

    /// `POST /instant-actions/:id/unapprove`: it no longer runs until it is saved with the slide again.
    public func unapproveInstantAction(_ id: String) async throws -> Entity {
        struct R: Decodable { var action: Entity }
        return try await post(Self.instantPath(id, "/unapprove"), NoBody(), as: R.self).action
    }

    /// `GET /instant-actions/:id/runs?limit=`: newest first, without output.
    public func instantRuns(_ id: String, limit: Int = 10) async throws -> [InstantActions.Run] {
        struct R: Decodable { var runs: [InstantActions.Run] }
        return try await get(Self.instantPath(id, "/runs"), query: ["limit": String(min(max(limit, 1), 50))], as: R.self).runs
    }

    /// `GET /instant-actions/:id/runs/:run_id?wait=`: one run with its output. With `wait` the hub holds the answer up
    /// to that many seconds (at most 20) until the run ends.
    public func instantRun(_ id: String, runId: String, wait: Int? = nil) async throws -> InstantActions.Run {
        struct R: Decodable { var run: InstantActions.Run }
        let path = Self.instantPath(id, "/runs/") + (runId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? runId)
        return try await get(path, query: ["wait": wait.map { String(min(max($0, 0), 20)) }], as: R.self).run
    }

    /// `POST /instant-actions/:id/run`, once. A lost answer (the network, a time-out, a gateway that gave up) throws
    /// `InstantActions.LostAnswer`; the hub's own refusals come back as answers or as `HubError.http`.
    public func runInstantAction(_ id: String, requestId: String?) async throws -> InstantActions.RunAnswer {
        struct B: Encodable { var request_id: String? }
        struct R: Decodable {
            var run: InstantActions.Run?
            var error: String?
            var needs_approval: Bool?
            var reason: String?
        }
        let path = Self.instantPath(id, "/run")
        let status: Int, data: Data
        do {
            (status, data) = try await transport.send(method: "POST", path: path, query: [:], body: try JSONCoding.data(B(request_id: requestId)))
        } catch let e as HubError {
            switch e {
            case .transport, .phoneUnreachable: throw InstantActions.LostAnswer(underlying: e)
            default: throw e
            }
        } catch {
            throw InstantActions.LostAnswer(underlying: error)
        }
        // A gateway in front of the hub that gave up waiting: the hub may well have started it.
        if status == 502 || status == 504 { throw InstantActions.LostAnswer(underlying: HubError.http(status: status, message: "no answer")) }
        let r = try? JSONCoding.decode(R.self, from: data)
        if (200..<300).contains(status), let run = r?.run { return .run(run, followed: false) }
        if status == 409, r?.needs_approval == true {
            let reason = r?.reason.flatMap(InstantActions.NeedsApproval.init(rawValue:))
            return .needsApproval(reason, message: reason.map(InstantActions.Texts.needsApproval) ?? r?.error ?? InstantActions.Texts.needsApproval(.never))
        }
        if status == 409, let run = r?.run { return .alreadyRunning(run) }
        if (200..<300).contains(status) { throw HubError.decoding("no run in the hub's answer") }
        throw Self.error(status: status, data: data)
    }

    /// A press of an action: runs it once, and never sends it again by itself (Client obligations 7). When the answer
    /// is lost, the newest run is read (`runs?limit=1`) and followed when this press started it
    /// (`InstantActions.followable`); only when the hub has none is `notStarted` answered, which offers the slide
    /// again. When even that cannot be read, `UnknownRun` is thrown: whether it ran is not known.
    /// `knownBefore` is the id of the newest run known before the press (the action's `last_run`).
    public func pressInstantAction(_ id: String, requestId: String = UUID().uuidString, pressedAt: Date = Date(), knownBefore: String?,
                                   checks: Int = 3, pause: Duration = .seconds(2)) async throws -> InstantActions.RunAnswer {
        do {
            return try await runInstantAction(id, requestId: requestId)
        } catch is InstantActions.LostAnswer {
            for attempt in 0..<max(1, checks) {
                if attempt > 0 { try? await Task.sleep(for: pause) }
                guard let runs = try? await instantRuns(id, limit: 1) else { continue }
                if let newest = runs.first, InstantActions.followable(newest, pressedAt: pressedAt, knownBefore: knownBefore) {
                    return .run(newest, followed: true)
                }
                return .notStarted
            }
            throw InstantActions.UnknownRun()
        }
    }

    /// Follows a run until it ends: asks with `wait=20` while it is running, and answers each state as it comes, the
    /// last one ended. A request that fails is asked again after a pause, up to `tries` times in a row.
    public func followInstantRun(_ id: String, runId: String, tries: Int = 5, pause: Duration = .seconds(3),
                                 each: @Sendable (InstantActions.Run) async -> Void = { _ in }) async throws -> InstantActions.Run {
        var failures = 0
        while true {
            try Task.checkCancellation()
            do {
                let run = try await instantRun(id, runId: runId, wait: 20)
                failures = 0
                await each(run)
                if !run.running { return run }
            } catch let e as HubError where e.isAuth {
                throw e
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                failures += 1
                if failures >= tries { throw error }
                try await Task.sleep(for: pause)
            }
        }
    }
}

extension InstantActions {
    /// The answer to a run was lost on the way: the hub may or may not have started it.
    public struct LostAnswer: Error, Sendable {
        public var underlying: Error
        public init(underlying: Error) { self.underlying = underlying }
    }
}
