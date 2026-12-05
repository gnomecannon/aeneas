import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// A slide that does one thing that matters: a thumb slid up a short track. The assistant's commands run with it
/// ("Slide up to run"), and an instant action is saved for running and run with it ("Slide up to save", "Slide up to
/// run"). A slide that stops short of the top springs back, so a brush while scrolling does nothing. Once it reaches
/// the top the thumb stays there and the words say it is working. VoiceOver reads it as one control with an action of
/// its own name (swiping up does it too); on the Mac the up arrow does it when it has keyboard focus, never Return.
/// To slide again, give it a new identity (`.id`), as each command and each run does.
struct SlideToRun: View {
    /// A high risk command: the thumb and its track in the danger color, as the card's border is.
    var danger = false
    /// The words beside the track before the slide.
    var label = "Slide up to run"
    /// The words once it reached the top, while the work is done ("Running", "Saving").
    var running = "Running"
    /// The line under the words, how to say no without sliding; nil for none.
    var skip: String? = "Or type a reply to skip it."
    /// What VoiceOver calls the control.
    var voiceLabel = "Slide up to run this command"
    /// The name of VoiceOver's action, which does what the slide does ("Run", "Save").
    var actionName = "Run"
    var onRun: () -> Void
    @State private var ran = false
    /// How far the thumb is up its track while a finger or the mouse moves it, 0 to `travel`. Back to 0 with a spring
    /// when the slide ends short or is taken over (a scroll can cancel it, and then no end is reported).
    @GestureState(reset: { _, t in t.animation = SlideToRun.springBack }) private var lift: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let trackWidth: CGFloat = 64
    static let trackHeight: CGFloat = 136
    static let knob: CGFloat = 52
    static let inset = (trackWidth - knob) / 2
    /// How far the thumb moves from the bottom of the track to the top.
    static let travel = trackHeight - knob - 2 * inset
    /// Let go above this share of the travel and it is done.
    static let runsAt: CGFloat = 0.85

    /// The thumb's way back down: a spring, or none with Reduce Motion. Read from the system, as a gesture's reset
    /// is set up before the view has its environment.
    static var springBack: Animation? {
        #if os(iOS)
        let calm = UIAccessibility.isReduceMotionEnabled
        #else
        let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #endif
        return calm ? nil : .spring(response: 0.35, dampingFraction: 0.6)
    }

    private var shown: CGFloat { ran ? Self.travel : lift }
    private var fill: AnyShapeStyle { danger ? AnyShapeStyle(StatusStyle.danger) : AnyShapeStyle(.tint) }
    private var onFill: AnyShapeStyle { danger ? AnyShapeStyle(StatusStyle(tone: .danger, use: .on)) : AnyShapeStyle(.onAccent) }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .trailing, spacing: 4) {
                Text(ran ? "\(running)\u{2026}" : label).font(.subheadline.weight(.semibold))
                // In the text color, not the lighter gray: it is the only way to say no.
                if !ran, let skip { Text(skip).font(.footnote) }
            }
            .multilineTextAlignment(.trailing)
            .fixedSize(horizontal: false, vertical: true)
            track
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(voiceLabel)
        .accessibilityValue(ran ? running : "")
        .accessibilityHint(ran ? "" : (skip ?? ""))
        .accessibilityAction(named: actionName) { run() }
        .accessibilityAdjustableAction { if $0 == .increment { run() } }
        #if os(iOS)
        .sensoryFeedback(.success, trigger: ran) { _, now in now }
        #endif
    }

    private var track: some View {
        ZStack(alignment: .bottom) {
            Capsule().fill(Color.secondary.opacity(0.15))
            Capsule().strokeBorder(Color.secondary.opacity(0.35), lineWidth: 1)
            // The track fills behind the thumb as it rises.
            Capsule().fill(fill.opacity(0.3))
                .frame(height: Self.knob + 2 * Self.inset + shown)
            Image(systemName: "chevron.up")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(maxHeight: .infinity, alignment: .top)
                .padding(.top, 12)
                .opacity(ran ? 0 : 1 - Double(lift / Self.travel))
            Circle().fill(fill)
                .frame(width: Self.knob, height: Self.knob)
                .overlay(Image(systemName: "hand.thumbsup.fill").font(.system(size: 22, weight: .semibold)).foregroundStyle(onFill))
                .shadow(color: .black.opacity(0.2), radius: 2, y: 1)
                .padding(.bottom, Self.inset)
                .offset(y: -shown)
                .gesture(slide)
        }
        .frame(width: Self.trackWidth, height: Self.trackHeight)
        .allowsHitTesting(!ran)
        #if os(macOS)
        // Reached with Tab when the Mac's keyboard navigation is on, as buttons are; the up arrow does it.
        .contentShape(.focusEffect, Capsule())
        .focusable(!ran, interactions: .activate)
        .onMoveCommand { if $0 == .up { run() } }
        #endif
    }

    /// Starts at the first touch, so the page does not scroll under a finger that is moving the thumb.
    private var slide: some Gesture {
        DragGesture(minimumDistance: 0)
            .updating($lift) { v, lift, _ in lift = Self.lift(v) }
            .onEnded { v in if Self.lift(v) >= Self.travel * Self.runsAt { run() } }
    }

    private static func lift(_ v: DragGesture.Value) -> CGFloat { min(max(-v.translation.height, 0), travel) }

    private func run() {
        guard !ran else { return }
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { ran = true }
        // The thumb is seen at the top, with its words, before the card makes way for what it started.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            onRun()
        }
    }
}
