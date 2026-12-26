use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::{Retained, Weak};
use objc2::runtime::ProtocolObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSButton, NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowStyleMask,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSObjectProtocol, NSOperationQueue, NSPoint,
};
use tauri::{LogicalPosition, WebviewWindow, WindowEvent};

// Left edge and vertical centre: the web title bar is 62 px tall (useTitleBarChrome.ts) and leaves
// 84 px for the lights (WindowControls.tsx).
pub const POSITION: LogicalPosition<f64> = LogicalPosition { x: 20., y: 31. };

struct Watch {
    close: Retained<NSButton>,
    observers: Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        let center = NSNotificationCenter::defaultCenter();
        for observer in &self.observers {
            unsafe { center.removeObserver((**observer).as_ref()) };
        }
    }
}

thread_local! {
    static WATCHES: RefCell<HashMap<String, Watch>> = RefCell::default();
}

/// AppKit moves the lights back to its default spot on layout passes that tao and wry never see.
pub fn attach(window: &WebviewWindow) {
    hold(window);
    let target = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Destroyed => {
            WATCHES.with_borrow_mut(|watches| watches.remove(target.label()));
        }
        WindowEvent::Resized(_)
        | WindowEvent::Focused(_)
        | WindowEvent::ThemeChanged(_)
        | WindowEvent::ScaleFactorChanged { .. } => hold(&target),
        _ => {}
    });
}

fn hold(window: &WebviewWindow) {
    if MainThreadMarker::new().is_none() {
        return;
    }
    let Ok(handle) = window.ns_window() else {
        return;
    };
    let ns_window: &NSWindow = unsafe { &*handle.cast() };
    place(ns_window);
    let Some((buttons, container)) = title_bar(ns_window) else {
        return;
    };
    WATCHES.with_borrow_mut(|watches| {
        let watched = watches.get(window.label());
        if watched.is_some_and(|watch| watch.close == buttons[0]) {
            return;
        }
        let mut observers = vec![observe(ns_window, &container)];
        observers.extend(buttons.iter().map(|button| observe(ns_window, button)));
        let [close, ..] = buttons;
        watches.insert(window.label().to_owned(), Watch { close, observers });
    });
}

fn observe(window: &NSWindow, view: &NSView) -> Retained<ProtocolObject<dyn NSObjectProtocol>> {
    let window = Weak::from(window);
    let changed = RcBlock::new(move |_: NonNull<NSNotification>| {
        let window = window.clone();
        let restore = RcBlock::new(move || {
            if let Some(window) = window.load() {
                place(&window);
            }
        });
        // Deferred: AppKit is still in its layout pass here.
        unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&restore) };
    });
    view.setPostsFrameChangedNotifications(true);
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSViewFrameDidChangeNotification),
            Some(view),
            None,
            &changed,
        )
    }
}

fn title_bar(window: &NSWindow) -> Option<([Retained<NSButton>; 3], Retained<NSView>)> {
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return None;
    }
    let buttons = [
        window.standardWindowButton(NSWindowButton::CloseButton)?,
        window.standardWindowButton(NSWindowButton::MiniaturizeButton)?,
        window.standardWindowButton(NSWindowButton::ZoomButton)?,
    ];
    let container = unsafe { buttons[0].superview()?.superview()? };
    (container.window().as_deref() == Some(window)).then_some((buttons, container))
}

fn place(window: &NSWindow) {
    let Some((buttons, container)) = title_bar(window) else {
        return;
    };
    let window_height = window.frame().size.height;
    let first = buttons[0].frame();
    let step = buttons[1].frame().origin.x - first.origin.x;

    // The same height tao and wry set on redraw; another one would make them fight this.
    let mut bar = container.frame();
    bar.size.height = first.size.height + POSITION.y;
    bar.origin.y = window_height - bar.size.height;
    if container.frame() != bar {
        container.setFrame(bar);
    }

    let center = NSPoint::new(0., window_height - POSITION.y);
    for (i, button) in buttons.iter().enumerate() {
        let Some(parent) = (unsafe { button.superview() }) else {
            return;
        };
        let frame = button.frame();
        let origin = NSPoint::new(
            POSITION.x + i as f64 * step,
            parent.convertPoint_fromView(center, None).y - frame.size.height / 2.,
        );
        if frame.origin != origin {
            button.setFrameOrigin(origin);
        }
    }
}
