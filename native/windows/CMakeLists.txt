cmake_minimum_required(VERSION 3.20)
project(LymageLauncher LANGUAGES CXX)

add_executable(Lymage WIN32 launcher.cpp)
target_compile_features(Lymage PRIVATE cxx_std_20)
target_compile_definitions(Lymage PRIVATE UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)
target_link_libraries(Lymage PRIVATE shell32 user32)

if(MSVC)
  set_property(TARGET Lymage PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
  target_compile_options(Lymage PRIVATE /W4 /permissive- /utf-8)
endif()
