#include <windows.h>
#include <dwmapi.h>
#include <DispatcherQueue.h>
#include <windows.ui.composition.interop.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Composition.Desktop.h>
#include <winrt/Windows.UI.Composition.h>

using namespace winrt;
using namespace Windows::UI::Composition;
using namespace Windows::UI::Composition::Desktop;

namespace {
// Electron calls these exports from its main UI thread. Reuse the dispatcher across turns.
Windows::System::DispatcherQueueController dispatcher{nullptr};
DesktopWindowTarget target{nullptr};
SpriteVisual glass{nullptr};
CompositionEllipseGeometry circle{nullptr};
HWND attachedWindow = nullptr;

void clearGlass() noexcept {
    if (attachedWindow && IsWindow(attachedWindow)) {
        const BOOL enabled = FALSE;
        DwmSetWindowAttribute(attachedWindow, DWMWA_USE_HOSTBACKDROPBRUSH, &enabled, sizeof(enabled));
    }
    attachedWindow = nullptr;
    glass = nullptr;
    circle = nullptr;
    target = nullptr;
}

void attachGlass(HWND window) {
    const BOOL enabled = TRUE;
    check_hresult(DwmSetWindowAttribute(window, DWMWA_USE_HOSTBACKDROPBRUSH, &enabled, sizeof(enabled)));
    attachedWindow = window;

    if (!Windows::System::DispatcherQueue::GetForCurrentThread()) {
        const DispatcherQueueOptions options{sizeof(DispatcherQueueOptions), DQTYPE_THREAD_CURRENT, DQTAT_COM_NONE};
        check_hresult(CreateDispatcherQueueController(options,
            reinterpret_cast<ABI::Windows::System::IDispatcherQueueController**>(put_abi(dispatcher))));
    }

    const Compositor compositor;
    auto interop = compositor.as<ABI::Windows::UI::Composition::Desktop::ICompositorDesktopInterop>();
    // Place the desktop blur beneath Electron's rendered dots and limit it to the circle.
    check_hresult(interop->CreateDesktopWindowTarget(window, FALSE,
        reinterpret_cast<ABI::Windows::UI::Composition::Desktop::IDesktopWindowTarget**>(put_abi(target))));
    circle = compositor.CreateEllipseGeometry();
    glass = compositor.CreateSpriteVisual();
    glass.Brush(compositor.CreateHostBackdropBrush());
    glass.Clip(compositor.CreateGeometricClip(circle));
    glass.Opacity(0.62f);
    target.Root(glass);
}
}

extern "C" __declspec(dllexport) int yapyap_set_assistant_glass(HWND window, double left, double top, double size) noexcept {
    const UINT dpi = GetDpiForWindow(window);
    if (!dpi || size <= 0) return 0;

    try {
        if (attachedWindow != window) {
            clearGlass();
            attachGlass(window);
        }
        const float scale = static_cast<float>(dpi) / USER_DEFAULT_SCREEN_DPI;
        const float diameter = static_cast<float>(size) * scale;
        const float radius = diameter / 2;
        circle.Center({radius, radius});
        circle.Radius({radius, radius});
        glass.Size({diameter, diameter});
        glass.Offset({static_cast<float>(left) * scale, static_cast<float>(top) * scale, 0});
        return 1;
    } catch (...) {
        clearGlass();
        return 0;
    }
}

extern "C" __declspec(dllexport) void yapyap_clear_assistant_glass() noexcept {
    clearGlass();
}
