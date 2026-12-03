import XCTest
@testable import EACore

/// Inbox and Next became one list, To do (`next`), on 2026-12-03. Nothing is made in the old Inbox, and a task still
/// stored there (the hub has not moved it yet) shows in To do so it never disappears.
@MainActor
final class ToDoListTests: XCTestCase {
    private func makeEngine() throws -> SyncEngine {
        let engine = SyncEngine(config: SharedConfig(suiteName: "eacore-todo-\(UUID().uuidString)"), platform: .iphone, store: try SyncStore.inMemory())
        engine.schedulesNotifications = false
        return engine
    }

    func testAStrayInboxTaskShowsInToDoByItsOrderAndTheInboxIsEmpty() async throws {
        let engine = try makeEngine()
        _ = await engine.create(kind: .task, fields: ["title": "Water the plants", "status": "next", "order": 1])
        _ = await engine.create(kind: .task, fields: ["title": "Call Jamie", "status": "inbox", "order": 2])
        _ = await engine.create(kind: .task, fields: ["title": "Pay Alex back", "status": "next", "order": 3])
        XCTAssertEqual(engine.tasks(status: .next).map { $0.str("title") }, ["Water the plants", "Call Jamie", "Pay Alex back"])
        XCTAssertEqual(engine.upNext.map { $0.str("title") }, ["Water the plants", "Call Jamie", "Pay Alex back"])
        XCTAssertTrue(engine.tasks(status: .inbox).isEmpty)
        XCTAssertEqual(Entity(kind: .task, fields: ["status": "inbox"]).taskStatus, "next")
        XCTAssertEqual(Entity(kind: .task, fields: ["status": "parked"]).taskStatus, "parked")
        XCTAssertFalse(TaskStatus.shown.contains(.inbox), "no one picks the old Inbox")
    }

    func testNewTasksGoToTheEndOfToDo() async throws {
        let engine = try makeEngine()
        _ = await engine.create(kind: .task, fields: ["title": "Water the plants", "status": "next", "order": 5])
        let made = await engine.createTask(title: "Buy stamps")
        XCTAssertEqual(made?.str("status"), "next")
        XCTAssertEqual(made?.number("order"), 6)
        let old = await engine.createTask(title: "From an old caller", status: .inbox)
        XCTAssertEqual(old?.str("status"), "next", "asked for the old Inbox, it is made in To do")
        let stray = await engine.create(kind: .task, fields: ["title": "Fix the gate", "status": "inbox", "order": 1])!
        let moved = await engine.moveTask(stray.id, to: .inbox)
        XCTAssertTrue(moved)
        XCTAssertEqual(engine.entities[stray.id]?.str("status"), "next")
        XCTAssertEqual(engine.entities[stray.id]?.number("order"), 8)
    }
}
