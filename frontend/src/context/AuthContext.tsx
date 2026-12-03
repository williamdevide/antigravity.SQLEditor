import React, { createContext, useContext, useEffect, useState, useMemo } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../services/firebase';
import { trackFirestoreOp } from '../services/firestoreTelemetryService';
import {
  syncUserProfile,
  getUserProfile,
  reloadCurrentUser,
  logoutUser,
  getPendingRegistrationData,
  ADMIN_EMAIL,
} from '../services/authService';
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import { updateClassPresence } from '../services/classroomRealtimeService';
import type { UserProfile } from '../types';

export type AuthModalTab = 'login' | 'register' | 'forgot' | 'verify';

interface AuthContextType {
  user: FirebaseUser | null;
  userProfile: UserProfile | null;
  isAdmin: boolean;
  isProfessor: boolean;
  isTeacherApproved: boolean;
  isPendingTeacher: boolean;
  isEmailVerified: boolean;
  isProfileIncomplete: boolean;
  loading: boolean;
  authModalOpen: boolean;
  authModalInitialTab: AuthModalTab;
  openAuthModal: (tab?: AuthModalTab) => void;
  closeAuthModal: () => void;
  setUserProfile: (profile: UserProfile | null) => void;
  refreshUserProfile: () => Promise<void>;
  refreshEmailVerification: () => Promise<boolean>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  // Controle do Modal de Autenticação
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalInitialTab, setAuthModalInitialTab] = useState<AuthModalTab>('login');

  const openAuthModal = (tab: AuthModalTab = 'login') => {
    setAuthModalInitialTab(tab);
    setAuthModalOpen(true);
  };

  const closeAuthModal = () => {
    setAuthModalOpen(false);
  };

  const refreshUserProfile = async () => {
    if (!auth.currentUser) {
      setUserProfile(null);
      return;
    }
    try {
      const p = await getUserProfile(auth.currentUser.uid);
      if (p) {
        setUserProfile(p);
      } else {
        const synced = await syncUserProfile(auth.currentUser);
        setUserProfile(synced);
      }
    } catch (err) {
      console.warn('Erro ao atualizar perfil do usuário:', err);
    }
  };

  const refreshEmailVerification = async (): Promise<boolean> => {
    const verified = await reloadCurrentUser();
    if (auth.currentUser) {
      setUser({ ...auth.currentUser });
      if (verified && userProfile && !userProfile.emailVerified) {
        setUserProfile({ ...userProfile, emailVerified: true });
      }
    }
    return verified;
  };

  const logout = async () => {
    if (user && userProfile?.classId && userProfile?.classStatus === 'approved') {
      try {
        await updateClassPresence({
          classId: userProfile.classId,
          uid: user.uid,
          displayName: formatStudentDisplayName(userProfile.displayName, userProfile.email),
          email: userProfile.email || user.email || '',
          role: userProfile.role || 'aluno',
          photoURL: userProfile.photoURL || user.photoURL || '',
          isOnline: false,
          force: true,
        });
      } catch (_) {}
    }
    await logoutUser();
    setUser(null);
    setUserProfile(null);
  };

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }

      setUser(currentUser);
      if (currentUser) {
        let didInitialSync = false;
        const isEmailAdmin =
          (currentUser.email || '').trim().toLowerCase() === ADMIN_EMAIL.toLowerCase();

        // Assina o documento de perfil diretamente em tempo real (1 leitura única no boot em vez de getDoc + onSnapshot)
        unsubProfile = onSnapshot(
          doc(db, 'users', currentUser.uid),
          async (snap) => {
            trackFirestoreOp('read', 1, 'user_profile');
            try {
              const hasPendingReg = Boolean(getPendingRegistrationData());
              if (!snap.exists()) {
                if (!didInitialSync) {
                  didInitialSync = true;
                  const created = await syncUserProfile(currentUser);
                  setUserProfile(created);
                }
                setLoading(false);
                return;
              }

              const data = {
                uid: snap.id,
                ...(snap.data() as Omit<UserProfile, 'uid'>),
              } as UserProfile;

              const needsAdminPromotion =
                isEmailAdmin && (data.role !== 'admin' || data.status !== 'active');
              const effectiveEmail = data.email || currentUser.email || '';
              const cleanedName =
                data.role !== 'professor' && effectiveEmail
                  ? formatStudentDisplayName(data.displayName, effectiveEmail)
                  : '';
              const needsNameHeal = Boolean(
                cleanedName &&
                  cleanedName !== (data.displayName || '').trim() &&
                  cleanedName !== 'Aluno'
              );

              if (!didInitialSync && (hasPendingReg || needsAdminPromotion || needsNameHeal)) {
                didInitialSync = true;
                const synced = await syncUserProfile(currentUser);
                setUserProfile(synced);
              } else {
                setUserProfile(data);
              }
            } catch (err) {
              console.warn('[AuthContext] Erro ao processar perfil do usuário:', err);
            } finally {
              setLoading(false);
            }
          },
          async (err) => {
            console.warn('[AuthContext] Erro ao ouvir atualizações do perfil:', err);
            try {
              const synced = await syncUserProfile(currentUser);
              setUserProfile(synced);
            } catch {
              // Fallback seguro caso Firestore esteja offline
              setUserProfile({
                uid: currentUser.uid,
                email: currentUser.email || '',
                displayName: isEmailAdmin
                  ? currentUser.displayName || 'Professor(a) SQLEditor'
                  : formatStudentDisplayName(currentUser.displayName || '', currentUser.email || ''),
                role: isEmailAdmin ? 'admin' : 'aluno',
                createdAt: new Date().toISOString(),
                emailVerified: currentUser.emailVerified,
                providerId: currentUser.providerData[0]?.providerId || 'password',
              });
            } finally {
              setLoading(false);
            }
          }
        );
      } else {
        setUserProfile(null);
        setLoading(false);
      }
    });

    return () => {
      if (unsubProfile) {
        unsubProfile();
      }
      unsubscribe();
    };
  }, []);

  const isAdmin = useMemo(() => {
    if (!user) return false;
    const isEmailAdmin = (user.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();
    return isEmailAdmin || userProfile?.role === 'admin';
  }, [user, userProfile]);

  const isProfessor = useMemo(() => {
    return userProfile?.role === 'professor';
  }, [userProfile]);

  const isTeacherApproved = useMemo(() => {
    if (!user) return false;
    if (isAdmin) return true;
    return userProfile?.role === 'professor' && userProfile?.status !== 'pending_approval' && userProfile?.status !== 'rejected';
  }, [user, isAdmin, userProfile]);

  const isPendingTeacher = useMemo(() => {
    return userProfile?.role === 'professor' && userProfile?.status === 'pending_approval';
  }, [userProfile]);

  const isProfileIncomplete = useMemo(() => {
    if (!user) return false;
    // Administrador e Professores não exigem preenchimento de turma de aluno
    if (isAdmin || isProfessor) return false;
    // O aluno pode ou não pertencer a uma turma (opcional)
    return false;
  }, [user, isAdmin, isProfessor]);

  const isEmailVerified = useMemo(() => {
    if (!user) return false;
    // Usuários do Google já possuem e-mail verificado
    if (user.providerData.some((p) => p.providerId === 'google.com')) return true;
    return !!user.emailVerified;
  }, [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        userProfile,
        isAdmin,
        isProfessor,
        isTeacherApproved,
        isPendingTeacher,
        isEmailVerified,
        isProfileIncomplete,
        loading,
        authModalOpen,
        authModalInitialTab,
        openAuthModal,
        closeAuthModal,
        setUserProfile,
        refreshUserProfile,
        refreshEmailVerification,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth deve ser utilizado dentro de um <AuthProvider>');
  }
  return context;
}

