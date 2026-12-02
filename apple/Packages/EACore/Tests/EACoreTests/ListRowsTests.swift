import XCTest
@testable import EACore

/// Rows of a list (ListRows.swift): the cases in packages/shared/test/list-rows-cases.json, which packages/shared's
/// listRows.test.ts reads too, so a fact's title and a person's row read the same on every device.
final class ListRowsTests: XCTestCase {
    private struct Cases: Decodable {
        struct Title: Decodable { var key: String; var person: String?; var title: String }
        struct Initials: Decodable { var name: String; var initials: String }
        struct Color: Decodable { var name: String; var index: Int }
        struct Subtitle: Decodable { var name: String; var fields: [String: JSONValue]; var subtitle: String? }
        var factTitles: [Title]
        var initials: [Initials]
        var palette: [String]
        var colors: [Color]
        var today: String
        var subtitles: [Subtitle]
    }

    private func load() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }   // EACoreTests, Tests, EACore, Packages, apple: the repository
        let data = try Data(contentsOf: root.appendingPathComponent("packages/shared/test/list-rows-cases.json"))
        return try JSONDecoder().decode(Cases.self, from: data)
    }

    func testFactTitleFromItsKey() throws {
        for c in try load().factTitles {
            XCTAssertEqual(ListRows.factTitle(c.key, person: c.person), c.title, c.key)
        }
    }

    func testInitials() throws {
        for c in try load().initials { XCTAssertEqual(ListRows.initials(c.name), c.initials, c.name) }
    }

    func testColorTheSameForTheSameName() throws {
        let cases = try load()
        XCTAssertEqual(ListRows.avatarColors, cases.palette)
        for c in cases.colors { XCTAssertEqual(ListRows.colorIndex(c.name), c.index, c.name) }
    }

    func testLineUnderAName() throws {
        let cases = try load()
        let d = cases.today.split(separator: "-").map { Int($0)! }
        let now = Calendar.current.date(from: DateComponents(year: d[0], month: d[1], day: d[2], hour: 15))!
        for c in cases.subtitles {
            let p = Entity(id: "p", kind: .person, fields: c.fields)
            XCTAssertEqual(ListRows.subtitle(p, now: now), c.subtitle, c.name)
        }
    }
}
