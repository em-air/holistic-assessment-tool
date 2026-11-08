import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { User } from '@supabase/supabase-js';
import { supabase, getProfile } from '../supabase-client';
import type { Profile, GradeLevel } from '../types/database';
import { logger } from '../utils/logger';

interface AuthContextType {
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  // Convenience getters
  studentName: string | null;
  grade: GradeLevel | null;
  isStudent: boolean;
  isTeacher: boolean;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch profile when user changes
  const fetchProfile = async (userId: string) => {
    const profileData = await getProfile(userId);
    setProfile(profileData);
    return profileData;
  };

  // Refresh profile manually
  const refreshProfile = async () => {
    if (user?.id) {
      await fetchProfile(user.id);
    }
  };

  useEffect(() => {
    // Get initial session
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      const currentUser = session?.user ?? null;
      setUser(currentUser);
      
      if (currentUser) {
        await fetchProfile(currentUser.id);
      }
      
      setLoading(false);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        const currentUser = session?.user ?? null;
        setUser(currentUser);

        if (currentUser) {
          // IMPORTANT: never await Supabase calls inside this callback. Supabase holds
          // its auth lock while the callback runs, so any call that needs the session
          // (getSession, .from(), signOut) would deadlock and hang the whole app.
          // Defer the work to the next tick instead.
          // SIGNED_IN gets a small delay to allow the trigger to create the profile.
          const delay = event === 'SIGNED_IN' ? 500 : 0;
          setTimeout(() => {
            fetchProfile(currentUser.id).catch(err => logger.error('Profile fetch failed:', err));
          }, delay);
        } else {
          setProfile(null);
        }
        
        setLoading(false);
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  const signOut = async () => {
    try {
      // Clear local state first to trigger UI updates immediately
      setUser(null);
      setProfile(null);
      // Then sign out from Supabase (clears sessionStorage)
      // Never let a stuck call block the UI: cap the wait at 5s. 'local' scope
      // clears this tab's session without needing a network round trip.
      await Promise.race([
        supabase.auth.signOut({ scope: 'local' }),
        new Promise(resolve => setTimeout(resolve, 5000)),
      ]);
    } catch (error) {
      logger.error('Error during sign out:', error);
      // Ensure state is cleared even if Supabase call fails
      setUser(null);
      setProfile(null);
    }
  };

  // Convenience getters
  const studentName = profile?.student_name || user?.user_metadata?.studentName || null;
  const grade = profile?.grade || (user?.user_metadata?.grade as GradeLevel) || null;
  const isStudent = profile?.role === 'student' || !profile?.role;
  const isTeacher = profile?.role === 'teacher';
  const isAdmin = profile?.role === 'admin';

  const value = {
    user,
    profile,
    loading,
    signOut,
    refreshProfile,
    studentName,
    grade,
    isStudent,
    isTeacher,
    isAdmin,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};