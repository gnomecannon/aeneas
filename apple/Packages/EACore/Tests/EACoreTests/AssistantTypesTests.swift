import XCTest
@testable import EACore

final class AssistantTypesTests: XCTestCase {
    func testHubHeldTurnSendsOnlyTheNewMessage() throws {
        let req = ChatRequest(session_id: "s1", message: "hi", images: ["AAAA"], allow_cloud: false)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONCoding.data(req)) as? [String: Any])
        XCTAssertEqual(json["message"] as? String, "hi")
        XCTAssertEqual(json["images"] as? [String], ["AAAA"])
        XCTAssertNil(json["messages"], "no history is sent; the hub keeps it")
        XCTAssertNil(json["task_type"], "auto mode is the hub default")
    }

    func testSessionAndPendingActionDecode() throws {
        let raw = """
        {"session_id":"s1","title":"Samba","task_type":"troubleshoot","created_at":"2026-10-27T20:00:00.000Z","last_at":"2026-10-27T20:01:00.000Z",
         "messages":[{"role":"user","content":"fix it","images":["abc"]},
                     {"role":"assistant","content":"Approve?","actions":[{"tool":"run_command","ok":true,"writes":false}],"approval":{"action_id":"a1","host":"storage","command":"systemctl restart smbd","status":"pending"}}],
         "summary":null,"summary_upto":0,
         "pending_action":{"id":"a1","host":"storage","command":"systemctl restart smbd","purpose":"restart Samba"}}
        """
        let s = try JSONCoding.decode(AISession.self, from: Data(raw.utf8))
        XCTAssertEqual(s.messages.count, 2)
        XCTAssertEqual(s.messages[0].images, ["abc"])
        XCTAssertEqual(s.messages[1].approval?.status, "pending")
        XCTAssertEqual(s.pending_action?.command, "systemctl restart smbd")
        let done = try JSONCoding.decode(ChatResponse.self, from: Data(#"{"reply":"ok","model":"m","backend":"ollama","redactions":0,"rules_applied":[],"mode":"troubleshoot","pending_action":{"id":"a2","host":"desktop","command":"Restart-Service x","risk":"medium"}}"#.utf8))
        XCTAssertEqual(done.pending_action?.host, "desktop")
        XCTAssertEqual(ToolAction.label("web_search"), "Searching the web")
        XCTAssertEqual(TaskType(rawValue: "auto"), .auto)
    }

    func testThinkHarderTravelsWithTheTurnAndComesBackWithTheChat() throws {
        let on = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONCoding.data(ChatRequest(session_id: "s1", message: "plan it", think: true))) as? [String: Any])
        XCTAssertEqual(on["think"] as? Bool, true)
        let off = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONCoding.data(ChatRequest(session_id: "s1", message: "hi", think: false))) as? [String: Any])
        XCTAssertEqual(off["think"] as? Bool, false, "off is said, so the hub keeps the chat's switch off")
        // The Watch says nothing: the hub's default, and the chat's switch stays as it is.
        let watch = try XCTUnwrap(try JSONSerialization.jsonObject(with: JSONCoding.data(ChatRequest(session_id: "watch-1", message: "hi"))) as? [String: Any])
        XCTAssertNil(watch["think"])
        let s = try JSONCoding.decode(AISession.self, from: Data(#"{"session_id":"s1","title":"Disks","task_type":"auto","created_at":"2026-12-05T10:00:00.000Z","last_at":"2026-12-05T10:00:00.000Z","messages":[],"summary":null,"summary_upto":0,"think":true,"pending_action":null,"working":null}"#.utf8))
        XCTAssertEqual(s.think, true)
        let old = try JSONCoding.decode(AISession.self, from: Data(#"{"session_id":"s1","title":"Disks","task_type":"auto","created_at":"2026-12-05T10:00:00.000Z","last_at":"2026-12-05T10:00:00.000Z","messages":[]}"#.utf8))
        XCTAssertNil(old.think, "a hub from before it says nothing")
        let item = try JSONCoding.decode([AISessionItem].self, from: Data(#"[{"session_id":"s1","title":"Disks","task_type":"auto","created_at":"x","last_at":"x","message_count":2,"preview":"","working":false,"think":true}]"#.utf8))
        XCTAssertEqual(item.first?.think, true)
        XCTAssertEqual(HTTPTransport.timeout(path: "ai/chat"), 600)
    }

    func testThinkHarderIsSwitchedOnTheHub() async throws {
        let t = ThinkTransport()
        let s = try await HubClient(transport: t).setAIChatThink("s1", true)
        XCTAssertEqual(s.think, true)
        XCTAssertEqual(t.calls.map(\.0), ["PATCH ai/sessions/s1"])
        XCTAssertEqual(t.calls.first.flatMap { try? JSONSerialization.jsonObject(with: $0.1 ?? Data()) as? [String: Bool] }, ["think": true])
    }
}

/// Records each request and answers with a chat whose switch is on.
private final class ThinkTransport: HubTransport, @unchecked Sendable {
    var calls: [(String, Data?)] = []
    func send(method: String, path: String, query: [String: String], body: Data?) async throws -> (status: Int, data: Data) {
        calls.append(("\(method) \(path)", body))
        return (200, Data(#"{"session_id":"s1","title":"Disks","task_type":"auto","created_at":"x","last_at":"x","messages":[],"think":true}"#.utf8))
    }
}
