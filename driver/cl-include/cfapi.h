/* The few Cloud Files declarations native/file-exchange uses, for a compiler without the Windows
   SDK's cfapi.h. Layouts follow the SDK documentation. The functions are loaded at run time. */
#pragma once
#include <windows.h>
typedef struct CF_SYNC_REGISTRATION {
  ULONG StructSize; LPCWSTR ProviderName; LPCWSTR ProviderVersion;
  LPCVOID SyncRootIdentity; DWORD SyncRootIdentityLength;
  LPCVOID FileIdentity; DWORD FileIdentityLength; GUID ProviderId;
} CF_SYNC_REGISTRATION;
typedef struct { USHORT Primary; USHORT Modifier; } CF_HYDRATION_POLICY;
typedef struct { USHORT Primary; USHORT Modifier; } CF_POPULATION_POLICY;
typedef struct CF_SYNC_POLICIES {
  ULONG StructSize; CF_HYDRATION_POLICY Hydration; CF_POPULATION_POLICY Population;
  DWORD InSync; DWORD HardLink; DWORD PlaceholderManagement;
} CF_SYNC_POLICIES;
#define CF_HYDRATION_POLICY_FULL 2
#define CF_POPULATION_POLICY_FULL 2
typedef DWORD CF_REGISTER_FLAGS;
#define CF_REGISTER_FLAG_NONE 0
