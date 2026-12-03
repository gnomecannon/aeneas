import XCTest
@testable import EACore

/// A task dropped on a list's chip moves to that list by name, as Edit's List picker moves it, and Undo puts the
/// `apple` field back as it was.
@MainActor
final class TaskListMoveTests: XCTestCase {
    private func engine() throws -> SyncEngine {
        let e = SyncEngine(config: SharedConfig(suiteName: "listmove-\(UUID().uuidString)"), platform: .iphone, store: try SyncStore.inMemory())
        e.schedulesNotifications = false
        return e
    }

    func testATaskMovesToTheListDroppedOnAndUndoPutsItBack() async throws {
        let e = try engine()
        let linked = Entity(kind: .task, fields: ["title": "Dish soap", "status": "next", "order": 1,
                                                  "apple": .object(["id": "A1", "list": "L1", "list_title": "Alex Shopping"])])
        await e.absorb([linked])
        let moved = await e.moveTask(linked.id, toList: "Jamie Shopping", defaultList: "Reminders")
        let before = try XCTUnwrap(moved)
        XCTAssertEqual(e.entities[linked.id]?.fields["apple"]?.objectValue?["list_title"]?.stringValue, "Jamie Shopping")
        XCTAssertEqual(e.entities[linked.id]?.fields["apple"]?.objectValue?["id"]?.stringValue, "A1", "the Apple item stays linked; the iPhone moves it")
        let again = await e.moveTask(linked.id, toList: "Jamie Shopping", defaultList: "Reminders")
        XCTAssertNil(again, "dropped on the list it is in: nothing changes")
        _ = await e.update(linked.id, fields: ["apple": before])
        XCTAssertEqual(e.entities[linked.id]?.fields["apple"]?.objectValue?["list_title"]?.stringValue, "Alex Shopping")
    }

    func testNoListSendsALinkedPersonalTaskToTheDefaultListAndLeavesAnUnlinkedOneOut() async throws {
        let e = try engine()
        let linked = Entity(kind: .task, fields: ["title": "Hair ties", "status": "next", "order": 1,
                                                  "apple": .object(["id": "A2", "list": "L2", "list_title": "Jamie Shopping"])])
        let loose = Entity(kind: .task, fields: ["title": "Buy stamps", "status": "next", "order": 2,
                                                 "apple": .object(["id": "", "list": "", "list_title": "Jamie Shopping"])])
        await e.absorb([linked, loose])
        _ = await e.moveTask(linked.id, toList: nil, defaultList: "Reminders")
        XCTAssertEqual(e.entities[linked.id]?.fields["apple"]?.objectValue?["list_title"]?.stringValue, "Reminders")
        _ = await e.moveTask(loose.id, toList: nil, defaultList: "Reminders")
        XCTAssertEqual(e.entities[loose.id]?.fields["apple"]?.objectValue?["list_title"]?.stringValue, "")
    }
}
