import XCTest
@testable import EACore

/// Places (Places.swift): the cases in packages/shared/test/place-cases.json, which packages/shared's places.test.ts
/// reads too, so every device guesses the chip and words a spot the same; the capture's place and spot on the way to the
/// hub and on the offline path; and the words the screens use. Made-up places: Home, Gym, an old flat and a cafe.
final class PlacesTests: XCTestCase {
    private struct Cases: Decodable {
        struct Place: Decodable {
            var id: String
            var updated_at: String
            var deleted_at: String?
            var fields: [String: JSONValue]
        }
        struct Guess: Decodable { var name: String; var last: PlaceChoice?; var onHome: Bool; var now: String; var want: String? }
        struct Suffix: Decodable { var name: String; var place: String?; var location: CaptureLocation?; var want: String }
        struct Spot: Decodable { var location: CaptureLocation; var words: String; var accuracy: String }
        var places: [Place]
        var guess: [Guess]
        var suffix: [Suffix]
        var spot: [Spot]
    }

    private func load() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }   // EACoreTests, Tests, EACore, Packages, apple: the repository
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: root.appendingPathComponent("packages/shared/test/place-cases.json")))
    }

    private func entities(_ c: Cases) -> [Entity] {
        c.places.map { Entity(id: $0.id, kind: .place, created_at: $0.updated_at, updated_at: $0.updated_at, deleted_at: $0.deleted_at, fields: $0.fields) }
    }

    // MARK: the shared cases

    func testTheChipGuessesTheSameOnEveryDevice() throws {
        let c = try load()
        XCTAssertFalse(c.guess.isEmpty)
        let places = entities(c)
        for g in c.guess {
            let now = try XCTUnwrap(ISO.date(g.now), g.name)
            XCTAssertEqual(Places.placeGuess(places: places, last: g.last, onHome: g.onHome, now: now), g.want, g.name)
        }
    }

    func testTheSpotInTheWordsEveryDeviceUses() throws {
        let c = try load()
        XCTAssertFalse(c.spot.isEmpty)
        for s in c.spot {
            XCTAssertEqual(Places.spotWords(s.location), s.words, "\(s.location)")
            XCTAssertEqual(Places.spotAccuracy(s.location), s.accuracy, "\(s.location)")
        }
    }

    func testTheDiaryLinesEndingTheSameAsTheHubs() throws {
        let c = try load()
        XCTAssertFalse(c.suffix.isEmpty)
        for s in c.suffix { XCTAssertEqual(Places.whereSuffix(place: s.place, location: s.location), s.want, s.name) }
    }

    func testOnlyNamedPlacesNotDeletedCanBePicked() throws {
        let c = try load()
        XCTAssertEqual(Places.live(entities(c)).map(\.id), ["p-home", "p-gym", "p-old-home"])
        // The home places first, then by name.
        XCTAssertEqual(Places.sorted(entities(c)).map(\.placeName), ["Home", "Old flat", "Gym"])
    }

    // MARK: the rest of places.ts

    func testTheSpotIsKeptToAboutAMeter() {
        let r = Places.roundSpot(CaptureLocation(lat: 45.523_104_9, lon: -122.676_495, accuracy_m: 7.5, at: "2026-12-07T12:00:00.000Z"))
        XCTAssertEqual(r.lat, 45.52310, accuracy: 1e-9)
        // Halves go up, as JavaScript's Math.round does: -12267649.5 becomes -12267649.
        XCTAssertEqual(r.lon, -122.67649, accuracy: 1e-9)
        XCTAssertEqual(r.accuracy_m, 8)
        XCTAssertEqual(r.at, "2026-12-07T12:00:00.000Z")
        XCTAssertNil(r.approximate)
        XCTAssertEqual(Places.roundSpot(CaptureLocation(lat: 1, lon: 2, approximate: true)).approximate, true)
        XCTAssertNil(Places.roundSpot(CaptureLocation(lat: 1, lon: 2, approximate: false)).approximate)
    }

    func testAWorkCaptureIsTheOneThatStartsWithWork() {
        XCTAssertTrue(Places.isWorkCapture("work: fix the build"))
        XCTAssertTrue(Places.isWorkCapture("  Work:call back"))
        XCTAssertFalse(Places.isWorkCapture("after work: gym"))
        XCTAssertFalse(Places.isWorkCapture("work out at 6"))
    }

    func testANamesAndAddressesLimitsAsTheHubKeepsThem() {
        XCTAssertEqual(Places.placeIssue(name: "   "), "Give the place a name.")
        XCTAssertEqual(Places.placeIssue(name: String(repeating: "a", count: 61)), "Keep the name to 60 characters.")
        XCTAssertNil(Places.placeIssue(name: String(repeating: "a", count: 60)))
        XCTAssertEqual(Places.placeIssue(name: "Home\nflat"), "Keep the name on one line.")
        // Trailing line breaks are trimmed, as JavaScript's trim does.
        XCTAssertNil(Places.placeIssue(name: "Home\n"))
        XCTAssertEqual(Places.placeIssue(name: "Home", address: String(repeating: "x", count: 301)), "Keep the address to 300 characters.")
        XCTAssertNil(Places.placeIssue(name: "Home", address: "12 Example St"))
    }

    func testSettingsSummaryLine() {
        func place(_ name: String, home: Bool = false) -> Entity {
            Entity(kind: .place, fields: ["name": .string(name), "home": .bool(home)])
        }
        XCTAssertEqual(Places.summary([]), "None yet")
        XCTAssertEqual(Places.summary([place("Gym")]), "Gym")
        XCTAssertEqual(Places.summary([place("Gym"), place("Home", home: true)]), "Home and Gym")
        XCTAssertEqual(Places.summary([place("Gym"), place("Home", home: true), place("Office")]), "Home, Gym and Office")
        XCTAssertEqual(Places.summary([place("Gym"), place("Home", home: true), place("Office"), place("Cafe")]), "Home, Cafe and 2 more")
    }

    func testWhatCaptureSaysOfTheSpot() {
        XCTAssertEqual(Places.foundLine(CaptureLocation(lat: 1, lon: 2, accuracy_m: 8)), "Exact spot, within 8 m")
        XCTAssertEqual(Places.foundLine(CaptureLocation(lat: 1, lon: 2)), "Exact spot")
        XCTAssertEqual(Places.foundLine(CaptureLocation(lat: 1, lon: 2, accuracy_m: 3000, approximate: true)),
                       "Only an approximate area: Precise Location is off for Aeneas in Settings.")
        XCTAssertEqual(Places.savedWithoutLine("Aeneas is not allowed to use your location."),
                       "Saved without the exact spot: Aeneas is not allowed to use your location.")
    }

    func testTheChoiceIsKeptOnTheDeviceNoPlaceIncluded() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "PlacesTests-\(UUID().uuidString)"))
        XCTAssertNil(PlaceChoice.load(from: defaults))
        let at = try XCTUnwrap(ISO.date("2026-12-07T11:40:00.000Z"))
        PlaceChoice.remember(nil, at: at, in: defaults)
        XCTAssertEqual(PlaceChoice.load(from: defaults), PlaceChoice(id: nil, at: "2026-12-07T11:40:00.000Z"))
        // Written as the shared code keeps it: `{ id, at }`, with a null id for No place.
        let raw = try XCTUnwrap(defaults.data(forKey: PlaceChoice.defaultsKey))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        XCTAssertTrue(obj["id"] is NSNull)
        PlaceChoice.remember("p-gym", at: at, in: defaults)
        XCTAssertEqual(PlaceChoice.load(from: defaults)?.id, "p-gym")
    }

    func testTypedAccessorsOfAPlaceAndACapture() {
        let p = Entity(kind: .place, fields: ["name": "  The  Rusty Nail ", "address": " 12 Example St ", "lat": 45.5, "lon": -122.6, "home": true])
        XCTAssertEqual(p.placeName, "The Rusty Nail")
        XCTAssertEqual(p.placeAddress, "12 Example St")
        XCTAssertEqual(p.placeSpot?.lat, 45.5)
        XCTAssertEqual(p.placeSpot?.lon, -122.6)
        XCTAssertTrue(p.placeIsHome)
        // Both or neither: half a spot is none.
        XCTAssertNil(Entity(kind: .place, fields: ["name": "Gym", "lat": 45.5]).placeSpot)

        let cap = Entity(kind: .capture, fields: ["text": "parked by the stairs", "place_id": "p-gym", "place": "Gym",
                                                  "location": ["lat": 45.5231, "lon": -122.6765, "accuracy_m": 8, "at": "2026-12-07T12:00:00.000Z"]])
        XCTAssertEqual(cap.capturePlaceId, "p-gym")
        XCTAssertEqual(cap.capturePlace, "Gym")
        XCTAssertEqual(cap.captureLocation, CaptureLocation(lat: 45.5231, lon: -122.6765, accuracy_m: 8, at: "2026-12-07T12:00:00.000Z"))
        XCTAssertNil(Entity(kind: .capture, fields: ["text": "x", "location": ["lat": "45", "lon": 1]]).captureLocation)
        XCTAssertNil(Entity(kind: .capture, fields: ["text": "x"]).captureLocation)
    }

    func testTheSpotAsAFieldHasOnlyItsSetKeys() throws {
        let v = CaptureLocation(lat: 1.5, lon: 2.5, accuracy_m: 3000, approximate: true).json
        XCTAssertEqual(v, ["lat": 1.5, "lon": 2.5, "accuracy_m": 3000, "approximate": true])
        XCTAssertEqual(CaptureLocation(v), CaptureLocation(lat: 1.5, lon: 2.5, accuracy_m: 3000, approximate: true))
        XCTAssertFalse(CaptureLocation(lat: 91, lon: 0).isValid)
        XCTAssertFalse(CaptureLocation(lat: 0, lon: 0, accuracy_m: 100_001).isValid)
        XCTAssertTrue(CaptureLocation(lat: -90, lon: 180, accuracy_m: 0, at: "2026-12-07T12:00:00.000Z").isValid)
    }

    func testTheRequestCarriesThePlaceAndSpotOnlyWhenSet() throws {
        let plain = try JSONSerialization.jsonObject(with: JSONEncoder().encode(CaptureRequest(text: "hi", source: .iphone))) as? [String: Any]
        XCTAssertNil(plain?["place_id"])
        XCTAssertNil(plain?["location"])
        let req = CaptureRequest(text: "hi", source: .iphone, place_id: "p-gym", location: CaptureLocation(lat: 1, lon: 2, accuracy_m: 8))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(req)) as? [String: Any])
        XCTAssertEqual(obj["place_id"] as? String, "p-gym")
        let loc = try XCTUnwrap(obj["location"] as? [String: Any])
        XCTAssertEqual(loc["lat"] as? Double, 1)
        XCTAssertEqual(loc["accuracy_m"] as? Double, 8)
        XCTAssertNil(loc["approximate"])
    }

    func testThePlacesModuleCountsAsOnOnlyWhileTheHubListsItOn() {
        let none: [ModuleInfo] = []
        XCTAssertFalse(none.isOn(.places))
        // Every other module not listed still counts as on, so nothing disappears before the hub answers.
        XCTAssertTrue(none.isOn(.voice))
        XCTAssertFalse([ModuleInfo(id: "places", title: "Places", on: false)].isOn(.places))
        XCTAssertTrue([ModuleInfo(id: "places", title: "Places", on: true)].isOn(.places))
        XCTAssertEqual(AppModule.of(kind: .place), .places)
        // An older hub that names no permissions: Places still asks for location.
        XCTAssertEqual(PermissionPlan.permissions(of: ModuleInfo(id: "places", title: "Places", on: true)), [.location])
    }

    func testTheSwitchNamesTheDevice() {
        XCTAssertEqual(Places.Texts.useLocation("Phone"), "Use Phone Location")
        XCTAssertEqual(Places.Texts.useLocation("Mac"), "Use Mac Location")
    }

    func testTheWordsHaveNoDashes() {
        let all = [Places.Texts.location, Places.Texts.noLocation, Places.Texts.addPlace, Places.Texts.editPlaces,
                   Places.Texts.useLocation("Phone"), Places.Texts.useLocation("iPad"), Places.Texts.useLocation("Mac"),
                   Places.Texts.homeToggle, Places.Texts.pickedAtHome, Places.Texts.finding, Places.Texts.approximate, Places.Texts.intro, Places.Texts.none,
                   Places.Texts.addHome, Places.Texts.hasSpot, Places.Texts.forgetSpot, Places.Texts.saveAsPlace, Places.Texts.openInMaps,
                   Places.Texts.savedWithout, Places.Texts.noneYet, DevicePermission.location.purpose]
        for t in all { XCTAssertNil(t.range(of: "[\u{2013}\u{2014}]", options: .regularExpression), t) }
    }
}

/// A hub that keeps what `POST /capture` was sent, or is out of reach.
private final class PlaceCaptureHub: HubTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _bodies: [[String: Any]] = []
    private var _down = false
    var bodies: [[String: Any]] { lock.withLock { _bodies } }
    var down: Bool { get { lock.withLock { _down } } set { lock.withLock { _down = newValue } } }

    func send(method: String, path: String, query: [String: String], body: Data?) async throws -> (status: Int, data: Data) {
        if down { throw HubError.transport("Could not connect to the server.") }
        switch path {
        case "capture":
            let obj = try JSONSerialization.jsonObject(with: body!) as! [String: Any]
            lock.withLock { _bodies.append(obj) }
            let id = obj["id"] as? String ?? UUID().uuidString.lowercased()
            let text = (obj["text"] as? String ?? "").replacingOccurrences(of: "\"", with: "")
            let capture = #"{"id":"\#(id)","kind":"capture","space":"personal","created_at":"2026-12-07T12:00:00.000Z","updated_at":"2026-12-07T12:00:00.000Z","deleted_at":null,"fields":{"text":"\#(text)","source":"iphone","processed":true},"field_ts":{}}"#
            return (201, Data(#"{"capture":\#(capture),"suggested_kind":"none"}"#.utf8))
        case "sync/push":
            let req = try JSONCoding.decode(PushRequest.self, from: body!)
            let applied = req.patches.enumerated().map { "{\"id\":\"\($0.element.id)\",\"seq\":\($0.offset + 1)}" }.joined(separator: ",")
            return (200, Data("{\"applied\":[\(applied)],\"rejected\":[],\"seq\":1}".utf8))
        case "sync/changes":
            return (200, Data("{\"changes\":[],\"seq\":1,\"more\":false}".utf8))
        default:
            return (200, Data("{}".utf8))
        }
    }
}

/// The capture's place and spot through the engine: sent to the hub, kept on the offline path, and never for work.
@MainActor
final class PlacesCaptureTests: XCTestCase {
    private let gym = "0f9e8d7c-6b5a-4321-8fed-00000000c0a1"

    private func engine(_ hub: PlaceCaptureHub) async throws -> SyncEngine {
        let config = SharedConfig(suiteName: "places-\(UUID().uuidString)")
        config.deviceId = "phone-1"
        let engine = SyncEngine(config: config, platform: .iphone, store: try SyncStore.inMemory())
        engine.schedulesNotifications = false
        engine.makeClient = { HubClient(transport: hub) }
        await engine.start()
        return engine
    }

    func testOnlineCaptureSendsThePlaceAndTheRoundedSpot() async throws {
        let hub = PlaceCaptureHub()
        let engine = try await engine(hub)
        defer { engine.stop() }
        _ = await engine.capture("parked by the stairs", placeId: gym,
                                 location: CaptureLocation(lat: 45.523_104_9, lon: -122.676_51, accuracy_m: 7.6, at: "2026-12-07T12:00:00.000Z"))
        let body = try XCTUnwrap(hub.bodies.last)
        XCTAssertEqual(body["place_id"] as? String, gym)
        let loc = try XCTUnwrap(body["location"] as? [String: Any])
        XCTAssertEqual(try XCTUnwrap(loc["lat"] as? Double), 45.5231, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(loc["lon"] as? Double), -122.67651, accuracy: 1e-9)
        XCTAssertEqual(loc["accuracy_m"] as? Double, 8)
        XCTAssertEqual(loc["at"] as? String, "2026-12-07T12:00:00.000Z")
    }

    func testOfflineCaptureKeepsThePlaceAndTheRoundedSpot() async throws {
        let hub = PlaceCaptureHub()
        hub.down = true
        let engine = try await engine(hub)
        defer { engine.stop() }
        let saved = await engine.capture("parked by the stairs", placeId: gym,
                                         location: CaptureLocation(lat: 45.523_104_9, lon: -122.676_51, accuracy_m: 7.6, at: "2026-12-07T12:00:00.000Z"))
        let e = try XCTUnwrap(saved)
        XCTAssertEqual(e.capturePlaceId, gym)
        XCTAssertEqual(e.bool("sort"), true)
        XCTAssertEqual(e.captureLocation, CaptureLocation(lat: 45.5231, lon: -122.67651, accuracy_m: 8, at: "2026-12-07T12:00:00.000Z"))
    }

    func testAWorkCaptureKeepsNeitherPlaceNorSpot() async throws {
        let hub = PlaceCaptureHub()
        let engine = try await engine(hub)
        defer { engine.stop() }
        _ = await engine.capture("work: call the vendor", placeId: gym, location: CaptureLocation(lat: 1, lon: 2, accuracy_m: 5))
        let body = try XCTUnwrap(hub.bodies.last)
        XCTAssertNil(body["place_id"])
        XCTAssertNil(body["location"])
        hub.down = true
        let again = await engine.capture("work: call the vendor again", placeId: gym, location: CaptureLocation(lat: 1, lon: 2))
        let offline = try XCTUnwrap(again)
        XCTAssertNil(offline.fields["place_id"])
        XCTAssertNil(offline.fields["location"])
    }

    func testASpotOutsideTheRangesOrAnIdTheHubWouldRefuseIsLeftOut() async throws {
        let hub = PlaceCaptureHub()
        let engine = try await engine(hub)
        defer { engine.stop() }
        _ = await engine.capture("somewhere odd", placeId: "not-an-id", location: CaptureLocation(lat: 120, lon: 2))
        let body = try XCTUnwrap(hub.bodies.last)
        XCTAssertNil(body["place_id"])
        XCTAssertNil(body["location"])
        hub.down = true
        let saved = await engine.capture("somewhere odder", placeId: "not-an-id", location: CaptureLocation(lat: 120, lon: 2))
        let e = try XCTUnwrap(saved)
        XCTAssertNil(e.fields["place_id"])
        XCTAssertNil(e.fields["location"])
    }
}
