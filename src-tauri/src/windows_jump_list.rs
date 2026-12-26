//! Register the Windows taskbar task for opening another workspace in the running process.
use windows::{
    core::{w, Interface, Result, HSTRING},
    Win32::{
        Storage::EnhancedStorage::PKEY_Title,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED,
        },
        UI::Shell::{
            Common::{IObjectArray, IObjectCollection},
            DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
            PropertiesSystem::IPropertyStore,
            ShellLink,
        },
    },
};

pub fn install(app_id: &str) {
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    use windows::Win32::{
        Foundation::APPMODEL_ERROR_NO_PACKAGE, Storage::Packaging::Appx::GetCurrentPackageFullName,
    };
    // A packaged process already has a taskbar identity, and WindowsApps executables
    // must be activated through the package rather than a shell link to current_exe.
    let mut length = 0;
    if unsafe { GetCurrentPackageFullName(&mut length, None) } != APPMODEL_ERROR_NO_PACKAGE {
        return;
    }
    let app_id = HSTRING::from(app_id);
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&app_id) } {
        log::warn!("setting the Windows taskbar identity failed: {e}");
        return;
    }
    // Use a dedicated STA rather than changing the apartment of the webview or async runtime.
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() {
            if let Err(e) = register(&app_id) {
                log::warn!("registering the New Window task failed: {e}");
            }
            CoUninitialize();
        }
    });
}

unsafe fn register(app_id: &HSTRING) -> Result<()> {
    let path = HSTRING::from(std::env::current_exe()?.as_os_str());
    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
    link.SetPath(&path)?;
    link.SetArguments(w!("--new-window"))?;
    link.SetDescription(w!("Create a new Voltius window"))?;
    link.SetIconLocation(&path, 0)?;
    let props: IPropertyStore = link.cast()?;
    use windows::Win32::System::{
        Com::StructuredStorage::{PropVariantChangeType, PROPVARIANT, PVCHF_DEFAULT},
        Variant::VT_LPWSTR,
    };
    let mut title = PROPVARIANT::default();
    PropVariantChangeType(&mut title, &"New Window".into(), PVCHF_DEFAULT, VT_LPWSTR)?;
    props.SetValue(&PKEY_Title, &title)?;
    props.Commit()?;
    let tasks: IObjectCollection =
        CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
    tasks.AddObject(&link)?;
    let list: ICustomDestinationList =
        CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
    list.SetAppID(app_id)?;
    let mut slots = 0;
    let _: IObjectArray = list.BeginList(&mut slots)?;
    list.AddUserTasks(&tasks.cast::<IObjectArray>()?)?;
    list.CommitList()
}
