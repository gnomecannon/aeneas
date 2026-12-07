import XCTest

/// The Assistant's message bar opens its chat options on a swipe up from anywhere inside its edge, the message box and
/// its buttons included, while the box keeps its own touches: a tap types, a press held first moves the cursor, a
/// sideways drag moves along the text. Runs in sample mode, so no hub is needed:
///
///     xcodebuild test ... -only-testing:EverythingAppUITests/ChatBarPullTests
final class ChatBarPullTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments += ["-EASample", "YES", "-EASection", "assistant"]
        app.launch()
        XCTAssertTrue(box.waitForExistence(timeout: 20), "the Assistant shows its message box")
        XCTAssertTrue(options(open: false, within: 5), "the options start folded")
    }

    private var box: XCUIElement { app.descendants(matching: .any).matching(identifier: "assistant.message").firstMatch }
    /// The grabber on the bar's top edge: its value starts with Open or Closed (EACore `BarText`).
    private var grabber: XCUIElement { app.buttons["Chat options"] }
    private var keyboardUp: Bool { app.keyboards.firstMatch.exists }

    /// Waits until the options are open (or folded), up to the timeout; false if they never got there.
    private func options(open: Bool, within timeout: TimeInterval) -> Bool {
        let p = NSPredicate(format: "value BEGINSWITH %@", open ? "Open" : "Closed")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: grabber)], timeout: timeout) == .completed
    }

    private func swipe(from start: XCUICoordinate, dx: CGFloat = 0, dy: CGFloat, hold: TimeInterval = 0.05) {
        start.press(forDuration: hold, thenDragTo: start.withOffset(CGVector(dx: dx, dy: dy)),
                    withVelocity: .fast, thenHoldForDuration: 0)
    }

    private func middle(of e: XCUIElement) -> XCUICoordinate { e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }

    func testSwipeUpOnTheMessageBoxOpensTheOptions() {
        swipe(from: middle(of: box), dy: -260)
        XCTAssertTrue(options(open: true, within: 3), "a swipe up on the box opens the chat options")
        XCTAssertFalse(keyboardUp, "the swipe does not start typing")
    }

    func testSwipeDownOnTheMessageBoxFoldsTheOptions() {
        swipe(from: middle(of: box), dy: -260)
        XCTAssertTrue(options(open: true, within: 3))
        swipe(from: middle(of: box), dy: 260)
        XCTAssertTrue(options(open: false, within: 3), "a swipe down on the box folds them")
    }

    func testSwipeUpFromTheSendButtonOpensTheOptions() {
        let send = app.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        // The box is empty, so Send is off: the swipe still pulls.
        swipe(from: middle(of: send), dy: -260)
        XCTAssertTrue(options(open: true, within: 3), "a swipe up from Send opens the chat options")
    }

    func testATapOnTheMessageBoxStillTypes() {
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "a tap on the box brings up the keyboard")
        box.typeText("Hello there")
        XCTAssertEqual(box.value as? String, "Hello there")
        XCTAssertFalse(options(open: true, within: 1), "a tap does not open the options")
    }

    func testAPressHeldFirstStaysTheBoxs() {
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        box.typeText("one two three four five")
        // Held still first, then dragged up: iOS moves the cursor, and the bar stays folded.
        swipe(from: middle(of: box), dy: -200, hold: 0.8)
        XCTAssertFalse(options(open: true, within: 2), "a press held first does not open the options")
        XCTAssertEqual(box.value as? String, "one two three four five", "the text is unchanged")
    }

    func testASidewaysDragStaysTheBoxs() {
        swipe(from: box.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)), dx: 160, dy: -20)
        XCTAssertFalse(options(open: true, within: 2), "a sideways drag does not open the options")
    }
}
