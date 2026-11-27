fn main() {
    #[cfg(windows)]
    {
        let mut res = winres::WindowsResource::new();
        res.set_icon("assets/app.ico");
        res.set("ProductName", "Antigravity Sync");
        res.set("FileDescription", "Antigravity Sync Desktop Companion");
        let _ = res.compile();
    }
}
