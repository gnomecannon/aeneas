import XCTest
@testable import EACore

/// The Library's order (LibraryOrder.swift): the cases in packages/shared/test/library-order-cases.json, which
/// packages/shared's library.test.ts reads too, so every device puts the areas in the same order.
final class LibraryOrderTests: XCTestCase {
    private struct Cases: Decodable {
        struct Read: Decodable { var raw: JSONValue?; var ok: [String]? }
        struct Order: Decodable { var why: String; var saved: [String]?; var order: [String] }
        struct Moved: Decodable { var why: String; var saved: [String]; var id: String; var target: String; var result: [String] }
        struct Neighbor: Decodable { var shown: [String]; var id: String; var delta: Int; var result: String? }
        var areas: [String]
        var read: [Read]
        var order: [Order]
        var moved: [Moved]
        var neighbor: [Neighbor]
    }

    private func load() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }   // EACoreTests, Tests, EACore, Packages, apple: the repository
        let data = try Data(contentsOf: root.appendingPathComponent("packages/shared/test/library-order-cases.json"))
        return try JSONDecoder().decode(Cases.self, from: data)
    }

    func testAreasAndTheirDefaultOrder() throws {
        XCTAssertEqual(LibraryOrder.areas, try load().areas)
    }

    func testWhatTheSettingTakes() throws {
        for c in try load().read {
            XCTAssertEqual(LibraryOrder.read(c.raw), c.ok, "\(String(describing: c.raw))")
        }
    }

    func testSavedFirstThenTheRestInTheirDefaultOrder() throws {
        for c in try load().order { XCTAssertEqual(LibraryOrder.order(c.saved), c.order, c.why) }
        XCTAssertTrue(LibraryOrder.isDefault(nil))
        XCTAssertTrue(LibraryOrder.isDefault(["plan", "notes"]))
        XCTAssertTrue(LibraryOrder.isDefault(["garden"]))
        XCTAssertFalse(LibraryOrder.isDefault(["notes"]))
    }

    func testADragMovesOneAreaToAnothersPlace() throws {
        for c in try load().moved {
            let out = LibraryOrder.moved(c.saved, id: c.id, onto: c.target)
            XCTAssertEqual(out, c.result, c.why)
            XCTAssertTrue(LibraryOrder.isValid(out), "the result is always a setting the hub takes")
        }
    }

    func testADragInAFullSettingStillFits() {
        let saved = (0..<40).map { "newer\($0)" }
        let out = LibraryOrder.moved(saved, id: "tech", onto: "plan")
        XCTAssertEqual(out.count, 40)
        XCTAssertEqual(LibraryOrder.order(out), LibraryOrder.order(["tech", "plan"]))
        XCTAssertTrue(LibraryOrder.isValid(out))
    }

    func testMoveUpAndDownPassTheAreaShownNextToIt() throws {
        for c in try load().neighbor {
            XCTAssertEqual(LibraryOrder.neighbor(c.shown, of: c.id, delta: c.delta), c.result, "\(c.shown) \(c.id) \(c.delta)")
        }
    }

    /// The feel setting carries it: a list that breaks a rule reads as none, and the default order is drawn.
    func testTheFeelSettingCarriesIt() throws {
        let ok = try JSONDecoder().decode(FeelSettings.self, from: Data(#"{"library_order":["tech","plan"]}"#.utf8))
        XCTAssertEqual(ok.library_order, ["tech", "plan"])
        XCTAssertEqual(ok.libraryOrder.prefix(2), ["tech", "plan"])
        for bad in [#"{"library_order":["plan","plan"]}"#, #"{"library_order":"plan"}"#, #"{}"#] {
            let f = try JSONDecoder().decode(FeelSettings.self, from: Data(bad.utf8))
            XCTAssertNil(f.library_order, bad)
            XCTAssertEqual(f.libraryOrder, LibraryOrder.areas, bad)
        }
        let back = try JSONDecoder().decode(FeelSettings.self, from: JSONEncoder().encode(ok))
        XCTAssertEqual(back.library_order, ["tech", "plan"])
    }
}
