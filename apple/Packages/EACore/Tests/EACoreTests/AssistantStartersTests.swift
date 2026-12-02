import XCTest
@testable import EACore

final class AssistantStartersTests: XCTestCase {
    /// Four short starters; Add a task waits in the box for the task, the others ask at once.
    func testStartersAskOrFillAsTheyShould() {
        let all = AssistantStarter.all
        XCTAssertEqual(all.map(\.label), ["What's on today?", "What should I do next?", "Add a task", "What did I capture this week?"])
        XCTAssertEqual(all.filter { !$0.sends }.map(\.prompt), ["Add a task: "], "only Add a task fills the box")
        for s in all where s.sends { XCTAssertEqual(s.prompt, s.label, "what is sent is what the chip says") }
        XCTAssertEqual(Set(all.map(\.id)).count, all.count)
    }

    func testStarterWordsArePlain() {
        for text in AssistantStarter.all.flatMap({ [$0.label, $0.prompt] }) + [AssistantStarter.intro] {
            XCTAssertNil(text.range(of: "[\u{2013}\u{2014}!]", options: .regularExpression), text)
        }
    }
}
