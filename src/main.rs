use std::{
    collections::{BTreeMap, HashMap},
    io::{self, Write},
    time::Duration,
};

use futures_lite::{Stream, StreamExt, stream};
use serde::Serialize;
use zbus::{
    Connection, Message, MessageStream, connection::Builder, fdo::DBusProxy, message::Sequence,
    zvariant::OwnedValue,
};

const ROOT: &str = "org.mpris.MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
const PLAYER_PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";

type Properties = HashMap<String, OwnedValue>;
type Players = BTreeMap<String, Player>;

fn take<T: TryFrom<OwnedValue>>(properties: &mut Properties, key: &str) -> Option<T> {
    properties.remove(key)?.try_into().ok()
}

#[derive(Default, PartialEq, Serialize)]
struct Track {
    title: String,
    artist: String,
    art: String,
}

impl From<OwnedValue> for Track {
    fn from(value: OwnedValue) -> Self {
        let mut metadata = Properties::try_from(value).unwrap_or_default();
        let artists: Vec<String> = take(&mut metadata, "xesam:artist").unwrap_or_default();
        Self {
            title: take(&mut metadata, "xesam:title").unwrap_or_default(),
            artist: artists.join(", "),
            art: take(&mut metadata, "mpris:artUrl").unwrap_or_default(),
        }
    }
}

#[derive(Default, Serialize)]
struct Player {
    owner: String,
    desktop: String,
    status: String,
    track: Track,
    #[serde(skip)]
    last_active: Sequence,
    #[serde(skip)]
    snapshot_at: Option<Sequence>,
}

impl Player {
    async fn connect(conn: &Connection, owner: String, when: Sequence) -> Self {
        let mut player = Self {
            owner,
            ..Self::default()
        };
        if let Ok(reply) = conn
            .call_method(
                Some(player.owner.as_str()),
                PATH,
                Some(PROPERTIES),
                "Get",
                &(ROOT, "DesktopEntry"),
            )
            .await
            && let Ok(value) = reply.body().deserialize::<OwnedValue>()
        {
            player.desktop = String::try_from(value).unwrap_or_default();
        }
        let _ = player.refresh(conn, when).await;
        player
    }

    fn update(&mut self, status: Option<String>, track: Option<Track>, when: Sequence) {
        let status_changed = status.as_ref().is_some_and(|s| s != &self.status);
        let track_changed = track.as_ref().is_some_and(|t| t != &self.track);
        if let Some(status) = status {
            self.status = status;
        }
        if let Some(track) = track {
            self.track = track;
        }
        if self.status == "Playing" && (status_changed || track_changed) {
            self.last_active = when;
        }
    }

    async fn refresh(&mut self, conn: &Connection, when: Sequence) -> zbus::Result<()> {
        let reply = conn
            .call_method(
                Some(self.owner.as_str()),
                PATH,
                Some(PROPERTIES),
                "GetAll",
                &(PLAYER,),
            )
            .await?;
        let mut properties: Properties = reply.body().deserialize()?;
        let status = take(&mut properties, "PlaybackStatus").unwrap_or_default();
        let track = properties
            .remove("Metadata")
            .map(Track::from)
            .unwrap_or_default();
        self.update(Some(status), Some(track), when);
        self.snapshot_at = Some(reply.recv_position());
        Ok(())
    }

    async fn properties_changed(
        &mut self,
        conn: &Connection,
        signal: &Message,
    ) -> zbus::Result<()> {
        let when = signal.recv_position();
        // Signals queued before GetAll returned are already reflected in its snapshot.
        if self.snapshot_at.is_some_and(|snapshot| when <= snapshot) {
            return Ok(());
        }
        let body = signal.body();
        let (_, mut changed, invalidated): (&str, Properties, Vec<&str>) = body.deserialize()?;
        if self.snapshot_at.is_none()
            || invalidated
                .iter()
                .any(|&key| matches!(key, "Metadata" | "PlaybackStatus"))
        {
            self.snapshot_at = None;
            return self.refresh(conn, when).await;
        }
        let status = take(&mut changed, "PlaybackStatus");
        let track = changed.remove("Metadata").map(Track::from);
        self.update(status, track, when);
        Ok(())
    }
}

async fn subscribe(conn: &Connection) -> zbus::Result<impl Stream<Item = zbus::Result<Message>>> {
    const OWNER_CHANGES: &str = "type='signal',sender='org.freedesktop.DBus',\
        interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0namespace='org.mpris.MediaPlayer2'";
    const PLAYER_CHANGES: &str = "type='signal',interface='org.freedesktop.DBus.Properties',\
        member='PropertiesChanged',path='/org/mpris/MediaPlayer2',arg0='org.mpris.MediaPlayer2.Player'";

    let owners = MessageStream::for_match_rule(OWNER_CHANGES, conn, None).await?;
    let properties = MessageStream::for_match_rule(PLAYER_CHANGES, conn, None).await?;
    Ok(stream::or(owners, properties))
}

async fn discover(conn: &Connection) -> zbus::Result<Players> {
    let bus = DBusProxy::new(conn).await?;
    let mut players = Players::new();
    for name in bus.list_names().await? {
        if name.starts_with(PLAYER_PREFIX)
            && let Ok(owner) = bus.get_name_owner(name.as_ref()).await
        {
            let player = Player::connect(conn, owner.to_string(), Sequence::default()).await;
            players.insert(name.to_string(), player);
        }
    }
    Ok(players)
}

async fn handle_signal(
    conn: &Connection,
    players: &mut Players,
    signal: &Message,
) -> zbus::Result<()> {
    let header = signal.header();
    if header
        .member()
        .is_some_and(|name| name == "NameOwnerChanged")
    {
        let body = signal.body();
        let (name, _, owner): (&str, &str, &str) = body.deserialize()?;
        if !name.starts_with(PLAYER_PREFIX) {
            return Ok(());
        }
        if owner.is_empty() {
            players.remove(name);
        } else if players.get(name).is_none_or(|p| p.owner != owner) {
            let player = Player::connect(conn, owner.to_owned(), signal.recv_position()).await;
            players.insert(name.to_owned(), player);
        }
    } else if let Some(sender) = header.sender() {
        for player in players.values_mut().filter(|p| p.owner == sender.as_str()) {
            player.properties_changed(conn, signal).await?;
        }
    }
    Ok(())
}

fn selected_player(players: &Players) -> Option<&Player> {
    players
        .values()
        .filter(|p| !p.track.title.is_empty() && matches!(p.status.as_str(), "Playing" | "Paused"))
        .max_by_key(|p| (p.status == "Playing", p.last_active))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let conn = Builder::session()?
        .method_timeout(Duration::from_secs(2))
        .build()
        .await?;
    let mut signals = subscribe(&conn).await?;
    let mut players = discover(&conn).await?;
    let mut last_line = String::new();
    loop {
        let line = serde_json::to_string(&selected_player(&players))?;
        if line != last_line {
            let mut out = io::stdout().lock();
            writeln!(out, "{line}")?;
            out.flush()?;
            last_line = line;
        }
        let Some(signal) = signals.next().await else {
            return Ok(());
        };
        let signal = signal?;
        if let Err(error) = handle_signal(&conn, &mut players, &signal).await {
            eprintln!("mujikad: {error}");
        }
    }
}
