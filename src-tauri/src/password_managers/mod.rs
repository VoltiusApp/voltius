//! Importing SSH keys and credentials from password managers through their own
//! CLIs, on the desktop. Nothing here keeps a connection open: entries are read
//! when the user imports or checks for changes.

pub mod links;
pub mod runner;
