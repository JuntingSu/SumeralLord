import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './stores/auth';
import Login from './pages/Login';
import Register from './pages/Register';
import ModeSelect from './pages/ModeSelect';
import Lobby from './pages/Lobby';
import CreateRoom from './pages/CreateRoom';
import Maps from './pages/Maps';
import Room from './pages/Room';
import Game from './pages/Game';
import PveRoom from './pages/PveRoom';
import PveGame from './pages/PveGame';
import Replay from './pages/Replay';
import DemoReplay from './pages/DemoReplay';
import History from './pages/History';
import Leaderboard from './pages/Leaderboard';
import Profile from './pages/Profile';
import ProfileSettings from './pages/ProfileSettings';
import SkinStudio from './pages/SkinStudio';
import MyWorks from './pages/MyWorks';
import MyAssets from './pages/MyAssets';
import CommunityAssets from './pages/CommunityAssets';
import TerrainEditor from './pages/TerrainEditor';
import TriggerMacroEditor from './pages/TriggerMacroEditor';
import Workshop from './pages/Workshop';

const NewMapEditorPage = lazy(() => import('./editor/NewMapEditorPage'));

function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.token);
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function Home() {
  const token = useAuth((s) => s.token);
  return <Navigate to={token ? '/modes' : '/login'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route
        path="/modes"
        element={
          <RequireAuth>
            <ModeSelect />
          </RequireAuth>
        }
      />
      <Route
        path="/workshop"
        element={
          <RequireAuth>
            <Workshop />
          </RequireAuth>
        }
      />
      <Route
        path="/lobby"
        element={
          <RequireAuth>
            <Lobby />
          </RequireAuth>
        }
      />
      <Route
        path="/create-room"
        element={
          <RequireAuth>
            <CreateRoom />
          </RequireAuth>
        }
      />
      <Route
        path="/maps"
        element={
          <RequireAuth>
            <Maps />
          </RequireAuth>
        }
      />
      {/* 地图编辑器：统一挂在 /mapeditor（原独立编辑器已下线） */}
      <Route
        path="/mapeditor"
        element={
          <RequireAuth>
            <Suspense fallback={null}>
              <NewMapEditorPage />
            </Suspense>
          </RequireAuth>
        }
      />
      {/* 旧地址兼容：/newmapeditor 永久重定向到 /mapeditor */}
      <Route path="/newmapeditor" element={<Navigate to="/mapeditor" replace />} />
      <Route
        path="/room/:roomId"
        element={
          <RequireAuth>
            <Room />
          </RequireAuth>
        }
      />
      <Route
        path="/pve"
        element={
          <RequireAuth>
            <PveRoom />
          </RequireAuth>
        }
      />
      <Route
        path="/campaign"
        element={<Navigate to="/pve" replace />}
      />
      <Route
        path="/pve/game"
        element={
          <RequireAuth>
            <PveGame />
          </RequireAuth>
        }
      />
      <Route
        path="/game/:roomId"
        element={
          <RequireAuth>
            <Game />
          </RequireAuth>
        }
      />
      <Route
        path="/replay/:gameId"
        element={
          <RequireAuth>
            <Replay />
          </RequireAuth>
        }
      />
      <Route path="/demo-replay" element={<DemoReplay />} />
      <Route
        path="/history"
        element={
          <RequireAuth>
            <History />
          </RequireAuth>
        }
      />
      <Route
        path="/leaderboard"
        element={
          <RequireAuth>
            <Leaderboard />
          </RequireAuth>
        }
      />
      <Route
        path="/profile"
        element={
          <RequireAuth>
            <Profile />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/settings"
        element={
          <RequireAuth>
            <ProfileSettings />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/skin"
        element={
          <RequireAuth>
            <SkinStudio />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/works"
        element={
          <RequireAuth>
            <MyWorks />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets"
        element={
          <RequireAuth>
            <MyAssets />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/community"
        element={
          <RequireAuth>
            <CommunityAssets />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/combo/new"
        element={
          <RequireAuth>
            <TriggerMacroEditor />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/combo/:id/edit"
        element={
          <RequireAuth>
            <TriggerMacroEditor />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/new"
        element={
          <RequireAuth>
            <TerrainEditor />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/:id/edit"
        element={
          <RequireAuth>
            <TerrainEditor />
          </RequireAuth>
        }
      />
      <Route
        path="/profile/assets/:id/view"
        element={
          <RequireAuth>
            <TerrainEditor readOnly />
          </RequireAuth>
        }
      />
    </Routes>
  );
}
